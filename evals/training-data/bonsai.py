"""Loads a Ternary Bonsai 27B GGUF (Q2_0) as a transformers model whose 4-bit weights are exact.

Needs `gguf` (llama.cpp's gguf-py on PYTHONPATH) and the base model's config.json beside the GGUF.

Stored weights are W_f = W*D*H: signs D and a normalized 1,024-wide block Hadamard H folded in. Every group of
64 is {-d, 0, +d}, which NF4 (64-wide blocks, levels -1, 0 and 1 included) holds without loss. So the layers keep
W_f and rotate their input, W*x = W_f*(H*(D*x)), as llama.cpp does. LoRA reads the unrotated input in both.
"""
import json, os
import numpy as np, torch, torch.nn as nn, bitsandbytes as bnb
from accelerate import init_empty_weights
import gguf
BLOCK = 1024

def hadamard(n, device, dtype):
    h = torch.ones(1, 1)
    while h.shape[0] < n: h = torch.cat([torch.cat([h, h], 1), torch.cat([h, -h], 1)], 0)
    return (h / n ** .5).to(device, dtype)

class Rotation:
    """Shared H and the sign vectors, keyed by input width."""
    def __init__(self, signs, device, dtype):
        self.H = hadamard(BLOCK, device, dtype); self.D = {w: s.to(device, dtype) for w, s in signs.items()}
    def into(self, x):   # x -> H*(D*x)
        s = x.shape; return ((x * self.D[s[-1]]).reshape(-1, BLOCK) @ self.H).reshape(s)
    def out(self, x):    # the inverse: D*(H*x)
        s = x.shape; return (x.reshape(-1, BLOCK) @ self.H).reshape(s) * self.D[s[-1]]

def unpack(raw):
    """Q2_0 bytes (rows x bytes) -> float32 weights. A block is an fp16 scale, then 64 two-bit codes (code - 1)."""
    r = raw.reshape(raw.shape[0], -1, 18)
    d = r[..., :2].contiguous().view(torch.float16).float()
    q = torch.stack([(r[..., 2:] >> s) & 3 for s in (0, 2, 4, 6)], -1).flatten(-2)
    return ((q.float() - 1) * d).flatten(1)

class RotatedLinear4bit(bnb.nn.Linear4bit):
    rot = None
    def forward(self, x): return super().forward(self.rot.into(x))

class SlicedHead(nn.Module):
    """The output layer in vocabulary slices: expanding all 248k rows at once needs 5 GB for a moment."""
    def __init__(self, parts, rot): super().__init__(); self.parts, self.rot = nn.ModuleList(parts), rot
    def forward(self, x):
        x = self.rot.into(x); return torch.cat([bnb.nn.Linear4bit.forward(p, x) for p in self.parts], -1)

class PackedEmbedding(nn.Module):
    """The embedding stays in its 2-bit form; only the looked-up rows are unpacked."""
    def __init__(self, raw, rot, dtype):
        super().__init__(); self.register_buffer('raw', raw, persistent=False); self.rot, self.dtype = rot, dtype
    def forward(self, ids):
        w = unpack(self.raw[ids.reshape(-1)])
        return self.rot.out(w.to(self.dtype)).reshape(*ids.shape, -1)

def load(path, config=None, device='cuda', dtype=torch.bfloat16, check=True):
    from transformers.models.qwen3_5.modeling_qwen3_5 import Qwen3_5ForCausalLM
    from transformers.models.qwen3_5.configuration_qwen3_5 import Qwen3_5TextConfig
    config = config or os.path.join(os.path.dirname(os.path.abspath(path)), 'config.json')
    cfg = Qwen3_5TextConfig(**json.load(open(config))['text_config']); cfg._attn_implementation = 'sdpa'
    r = gguf.GGUFReader(path); T = {t.name: t for t in r.tensors}
    meta = lambda k: r.fields[k].contents()
    widths, vals, signs, i = meta('prism.hadamard.sign_widths'), meta('prism.hadamard.sign_values'), {}, 0
    for w in widths: signs[w] = torch.tensor(vals[i:i + w], dtype=torch.float32); i += w
    folded = set(meta('prism.hadamard.weight_names')); rot = Rotation(signs, device, dtype)
    nk, nv, hd = cfg.linear_num_key_heads, cfg.linear_num_value_heads, cfg.linear_value_head_dim
    def ungroup(x, width):   # GGUF holds value heads tiled; transformers has them grouped by key head
        idx = torch.arange(nv * width).reshape(nk, nv // nk, width).permute(1, 0, 2).reshape(-1)
        return x[torch.argsort(idx).to(x.device)]
    raw = lambda n: torch.from_numpy(np.array(T[n].data)).to(device)
    f = lambda n: torch.from_numpy(np.array(T[n].data)).float()
    with init_empty_weights(include_buffers=False): model = Qwen3_5ForCausalLM(cfg)
    stats = dict(exact=0, worst=0.0)
    def linear(parent, attr, name, rows=None, slices=1):
        assert name in folded, name
        x = raw(name); w = torch.cat([unpack(c).cpu() for c in x.split(8192)]); del x
        if rows: w = rows(w)
        parts = [quantized(p) for p in w.chunk(slices)]
        setattr(parent, attr, parts[0] if slices == 1 else SlicedHead(parts, rot)); torch.cuda.empty_cache()
    def quantized(w):
        m = RotatedLinear4bit(w.shape[1], w.shape[0], bias=False, compute_dtype=dtype, quant_type='nf4', compress_statistics=False)
        m.rot = rot
        m.weight = bnb.nn.Params4bit(w, requires_grad=False, quant_type='nf4', compress_statistics=False).to(device)
        if check:
            back = bnb.functional.dequantize_4bit(m.weight.data, m.weight.quant_state).cpu().float()
            stats['worst'] = max(stats['worst'], (back.reshape(w.shape) - w).abs().max().item()); stats['exact'] += 1; del back
        return m
    def param(parent, attr, value): setattr(parent, attr, nn.Parameter(value.to(device, torch.float32 if 'norm' in type(parent).__name__.lower() else dtype), requires_grad=False))
    NORM = 1.0 if NORM_PLUS_ONE else 0.0
    linear(model, 'lm_head', 'output.weight', slices=8)
    for n, layer in enumerate(model.model.layers):
        b = f'blk.{n}.'
        for attr, g in (('gate_proj', 'ffn_gate'), ('up_proj', 'ffn_up'), ('down_proj', 'ffn_down')): linear(layer.mlp, attr, b + g + '.weight')
        param(layer.input_layernorm, 'weight', f(b + 'attn_norm.weight') - NORM)
        param(layer.post_attention_layernorm, 'weight', f(b + 'post_attention_norm.weight') - NORM)
        if cfg.layer_types[n] == 'full_attention':
            a = layer.self_attn
            for attr, g in (('q_proj', 'attn_q'), ('k_proj', 'attn_k'), ('v_proj', 'attn_v'), ('o_proj', 'attn_output')): linear(a, attr, b + g + '.weight')
            param(a.q_norm, 'weight', f(b + 'attn_q_norm.weight') - NORM); param(a.k_norm, 'weight', f(b + 'attn_k_norm.weight') - NORM)
        else:
            l = layer.linear_attn; qk = l.key_dim * 2
            linear(l, 'in_proj_qkv', b + 'attn_qkv.weight', lambda w: torch.cat([w[:qk], ungroup(w[qk:], hd)]))
            linear(l, 'in_proj_z', b + 'attn_gate.weight', lambda w: ungroup(w, hd))
            linear(l, 'out_proj', b + 'ssm_out.weight')   # stored grouped already (gdn_v_grouped)
            param(l.in_proj_a, 'weight', ungroup(f(b + 'ssm_alpha.weight'), 1)); param(l.in_proj_b, 'weight', ungroup(f(b + 'ssm_beta.weight'), 1))
            c = f(b + 'ssm_conv1d.weight'); param(l.conv1d, 'weight', torch.cat([c[:qk], ungroup(c[qk:], hd)]).unsqueeze(1))
            l.A_log = nn.Parameter(ungroup(torch.log(-f(b + 'ssm_a')), 1).to(device), requires_grad=False)
            l.dt_bias = nn.Parameter(ungroup(f(b + 'ssm_dt.bias'), 1).to(device), requires_grad=False)
            param(l.norm, 'weight', f(b + 'ssm_norm.weight'))
    param(model.model.norm, 'weight', f('output_norm.weight') - NORM)
    model.model.embed_tokens = PackedEmbedding(raw('token_embd.weight'), rot, dtype)
    left = [n for n, p in model.named_parameters() if p.is_meta]; assert not left, left[:5]
    for m in model.modules():
        for k, v in list(m._buffers.items()):
            if v is not None and v.device.type != device: m._buffers[k] = v.to(device)
    return model.eval(), stats

import inspect
from transformers.models.qwen3_5 import modeling_qwen3_5 as _m
# The GGUF stores the full norm scale. Recent transformers versions store it minus one.
_src = inspect.getsource(_m.Qwen3_5RMSNorm.forward) + inspect.getsource(_m.Qwen3_5RMSNorm.__init__)
NORM_PLUS_ONE = '1.0 +' in _src or '1 +' in _src or 'zeros' in _src
