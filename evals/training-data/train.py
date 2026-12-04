#!/usr/bin/env python3
"""LoRA fine-tune on the merged training records, saving an adapter every N records.

  python train.py --train train.jsonl --name qwen35-4b-dd --out runs
      [--model Qwen/Qwen3.5-4B | bonsai.gguf] [--epochs 1] [--every 100] [--max-records N]
      [--seq-len 8192] [--rank 16] [--lr 2e-4] [--batch 2] [--accum 2] [--seed 0]
      [--resume <checkpoint folder>]

Each epoch gets its own stratified shuffle: every task/slice is shuffled, then the
slices are interleaved by jittered position, so each window of `--every` records holds
about the same mix. Records are fed in that order (no further shuffling), and the
learning rate is constant after warmup, so checkpoints differ only in how much they saw.

Adapters land at <out>/<name>_epoch<e>_step<records in epoch, 5 digits>.
Only the assistant reply is trained on; records over `--seq-len` tokens are skipped.
"""
import argparse, json, random
from collections import defaultdict
from pathlib import Path


def order(records, seed):
    """Stratified shuffle: each record's key is its jittered position within its slice."""
    rng = random.Random(seed)
    groups = defaultdict(list)
    for r in records:
        groups[(r['task'], r['slice'])].append(r)
    keyed = []
    for g in groups.values():
        rng.shuffle(g)
        keyed += [((i + rng.random()) / len(g), r) for i, r in enumerate(g)]
    keyed.sort(key=lambda kr: kr[0])
    return [r for _, r in keyed]


def checkpoint_name(name, records, per_epoch):
    epoch = (records - 1) // per_epoch + 1
    return f'{name}_epoch{epoch}_step{records - (epoch - 1) * per_epoch:05d}'


def resume_start(state, per_step, per_epoch, epochs):
    """Records a checkpoint has seen, from its train_state.json: where `--resume` picks up.
    The epoch size must match, or the regenerated stream would skip or repeat records."""
    n = state['records']
    if n % per_step:
        raise ValueError(f'Couldn\'t resume: {n} records is not a multiple of `--batch` x `--accum` ({per_step}).')
    if 'per_epoch' in state:
        if state['per_epoch'] != per_epoch:
            raise ValueError(f'Couldn\'t resume: the checkpoint\'s epochs held {state["per_epoch"]} records, these settings '
                             f'give {per_epoch}. Use the `--batch` x `--accum` it was trained with.')
    # An older checkpoint doesn't record its epoch size. With one epoch the order doesn't depend
    # on it, so skipping is exact; with more, the epoch boundary may have moved.
    elif epochs > 1:
        raise ValueError('Couldn\'t resume: the checkpoint doesn\'t record its epoch size, so it can only resume '
                         'a one-epoch run (`--epochs 1`).')
    return n


def answer_start(labels):
    """The first column where any row of a (rows x tokens) batch is trained on."""
    return min(next(i for i, t in enumerate(row) if t != -100) for row in labels.tolist())


def split_plan(msgs):
    """Moves the reply's `<think>` block to `reasoning_content`. Qwen3.5's template finds it in the
    content; Qwen3.8's doesn't, and would put an empty plan in front of it."""
    c = msgs[-1]['content']
    if not c.startswith('<think>') or '</think>' not in c:
        return msgs
    plan, reply = c[len('<think>'):].split('</think>', 1)
    return msgs[:-1] + [{'role': 'assistant', 'reasoning_content': plan.strip(), 'content': reply.lstrip('\n')}]


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--train', required=True)
    p.add_argument('--name', required=True)
    p.add_argument('--out', required=True)
    p.add_argument('--model', default='Qwen/Qwen3.5-4B', help='a Hugging Face model, or a Ternary Bonsai 27B Q2_0 .gguf')
    p.add_argument('--tokenizer', default='Qwen/Qwen3.8-27B', help='for a .gguf model')
    p.add_argument('--epochs', type=int, default=1)
    p.add_argument('--every', type=int, default=100)
    p.add_argument('--max-records', type=int)
    p.add_argument('--seq-len', type=int, default=8192)
    p.add_argument('--rank', type=int, default=16)
    p.add_argument('--lr', type=float, default=2e-4)
    p.add_argument('--batch', type=int, default=2)
    p.add_argument('--accum', type=int, default=2)
    p.add_argument('--seed', type=int, default=0)
    p.add_argument('--resume', help='a checkpoint folder: load its adapter and skip the records it saw '
                                    '(same --train, --seed and --epochs; optimizer state starts fresh)')
    a = p.parse_args()
    per_step = a.batch * a.accum
    if a.every % per_step:
        p.error(f'`--every` ({a.every}) must be a multiple of `--batch` x `--accum` ({per_step}).')
    resume_state = json.loads((Path(a.resume) / 'train_state.json').read_text()) if a.resume else None

    ternary = a.model.endswith('.gguf')
    if not ternary:
        from unsloth import FastModel  # first, so it can patch transformers
    import torch
    from torch.utils.data import SequentialSampler
    from transformers import Trainer, TrainingArguments, TrainerCallback, DataCollatorForSeq2Seq

    # Leave the driver some room: PyTorch then frees its cache at the cap, where a full card crashes.
    torch.cuda.set_per_process_memory_fraction(0.92 if ternary else 0.9)

    if ternary:
        import bonsai
        from peft import LoraConfig, get_peft_model
        from transformers import AutoTokenizer
        tok = AutoTokenizer.from_pretrained(a.tokenizer)
        model, _ = bonsai.load(a.model, check=False)
        model.is_loaded_in_4bit, model.config.use_cache = True, False
        model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={'use_reentrant': False})
        model = get_peft_model(model, LoraConfig(r=a.rank, lora_alpha=a.rank, lora_dropout=0, target_modules=[
            'q_proj', 'k_proj', 'v_proj', 'o_proj', 'gate_proj', 'up_proj', 'down_proj', 'in_proj_qkv', 'in_proj_z', 'out_proj']))
    else:
        model, proc = FastModel.from_pretrained(a.model, max_seq_length=a.seq_len, load_in_4bit=True)
        tok = getattr(proc, 'tokenizer', proc)
        model = FastModel.get_peft_model(model, r=a.rank, lora_alpha=a.rank, lora_dropout=0,
                                         finetune_vision_layers=False, finetune_language_layers=True,
                                         finetune_attention_modules=True, finetune_mlp_modules=True,
                                         use_gradient_checkpointing='unsloth', random_state=a.seed)
    if a.resume:
        from peft import set_peft_model_state_dict
        from safetensors.torch import load_file
        r = set_peft_model_state_dict(model, load_file(str(Path(a.resume) / 'adapter_model.safetensors')))
        if getattr(r, 'unexpected_keys', None):
            raise SystemExit(f"Couldn't resume: {len(r.unexpected_keys)} adapter weights don't match the model.")
        print(f'Loaded the adapter from {a.resume}.')

    def encode(r):
        msgs = split_plan(r['messages'])
        text = tok.apply_chat_template(msgs, tokenize=False)
        head = tok.apply_chat_template(msgs[:-1], tokenize=False, add_generation_prompt=True)
        if not text.startswith(head):
            return None
        prompt = tok(head, add_special_tokens=False)['input_ids']
        full = prompt + tok(text[len(head):], add_special_tokens=False)['input_ids']
        if len(full) > a.seq_len:
            return None
        return {'input_ids': full, 'attention_mask': [1] * len(full),
                'labels': [-100] * len(prompt) + full[len(prompt):]}

    records = [json.loads(l) for l in open(a.train, encoding='utf-8') if l.strip()]
    encoded, skipped = [], 0
    for r in records:
        e = encode(r)
        if e is None:
            skipped += 1
        else:
            e['_slice'] = (r['task'], r['slice'])
            encoded.append(e)
    per_epoch = len(encoded) - len(encoded) % per_step
    print(f'{len(encoded)} records usable, {skipped} skipped (over {a.seq_len} tokens or template mismatch).')
    start = 0
    if resume_state:
        try:
            start = resume_start(resume_state, per_step, per_epoch, a.epochs)
        except ValueError as e:
            p.error(str(e))

    stream = []
    for e in range(a.epochs):
        stream += order([{**x, 'task': x['_slice'][0], 'slice': x['_slice'][1]} for x in encoded], a.seed + e)[:per_epoch]
    if a.max_records:
        stream = stream[:a.max_records - a.max_records % per_step]
    total = len(stream)
    stream = [{k: x[k] for k in ('input_ids', 'attention_mask', 'labels')} for x in stream[start:]]
    print(f'Training on records {start + 1}-{total}, {per_epoch} per epoch, an adapter every {a.every}.')

    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)

    class Save(TrainerCallback):
        def on_step_end(self, args, state, control, **kw):
            seen = start + state.global_step * per_step
            if seen % a.every == 0 or seen == total:
                d = out / checkpoint_name(a.name, seen, per_epoch)
                model.save_pretrained(d)
                (d / 'train_state.json').write_text(json.dumps(
                    {'records': seen, 'per_epoch': per_epoch, 'step': state.global_step,
                     'loss': state.log_history[-1:]}, indent=2))

    class InOrder(Trainer):
        def _get_train_sampler(self, *args, **kw):
            return SequentialSampler(self.train_dataset)

        # Predict only from the last prompt token on. Logits for a whole page (its length times a
        # 248k vocabulary) don't fit on a 24 GB GPU, and the prompt isn't trained on anyway.
        def compute_loss(self, model, inputs, return_outputs=False, num_items_in_batch=None):
            labels = inputs.pop('labels')
            first = answer_start(labels)
            if ternary:
                return self.sliced_loss(inputs, labels, first, num_items_in_batch)
            out = model(**inputs, logits_to_keep=labels.shape[1] - first + 1)
            loss = torch.nn.functional.cross_entropy(out.logits[:, :-1].float().flatten(0, 1), labels[:, first:].flatten(),
                                                     ignore_index=-100, reduction='sum')
            # Like the model's own loss: over the whole step's tokens when the trainer counts them, else this batch's.
            whole = num_items_in_batch is not None and self.model_accepts_loss_kwargs
            loss = loss / (num_items_in_batch if whole else (labels != -100).sum())
            return (loss, out) if return_outputs else loss

        # The 27B leaves about 8 GB for training, and the logits of a 1,900-token answer alone don't fit.
        # So predict 256 tokens at a time, and redo each slice in the backward pass instead of keeping it.
        def sliced_loss(self, inputs, labels, first, num_items_in_batch):
            base, total = self.model.get_base_model(), 0
            nll = lambda h, y: torch.nn.functional.cross_entropy(
                base.lm_head(h).float().flatten(0, 1), y.flatten(), ignore_index=-100, reduction='sum')
            with torch.autocast('cuda', torch.bfloat16):
                hidden = base.model(**inputs).last_hidden_state[:, first - 1:-1]
                for h, y in zip(hidden.split(256, 1), labels[:, first:].split(256, 1)):
                    total = total + torch.utils.checkpoint.checkpoint(nll, h, y, use_reentrant=False)
            whole = num_items_in_batch is not None and self.model_accepts_loss_kwargs
            return total / (num_items_in_batch if whole else (labels != -100).sum())

    trainer = InOrder(
        model=model, train_dataset=stream, callbacks=[Save()],
        data_collator=DataCollatorForSeq2Seq(tok, padding=True, label_pad_token_id=-100),
        args=TrainingArguments(
            output_dir=str(out / '.trainer'), per_device_train_batch_size=a.batch,
            gradient_accumulation_steps=a.accum, num_train_epochs=1, learning_rate=a.lr,
            lr_scheduler_type='constant_with_warmup', warmup_steps=5, logging_steps=5,
            save_strategy='no', bf16=torch.cuda.is_bf16_supported(), optim='adamw_8bit',
            seed=a.seed, report_to='none', remove_unused_columns=False, dataloader_drop_last=True))
    trainer.train()


if __name__ == '__main__':
    main()
