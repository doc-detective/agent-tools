# python3 evals/training-data/test_train.py
from collections import Counter
from train import order, checkpoint_name, resume_start

recs = [{'task': 'generate', 'slice': 'web', 'i': i} for i in range(600)] \
     + [{'task': 'inline', 'slice': 'cli', 'i': i} for i in range(300)] \
     + [{'task': 'generate', 'slice': 'cli', 'i': i} for i in range(100)]
o = order(recs, 0)
assert sorted(map(id, o)) == sorted(map(id, recs)), 'every record once'
for w in range(0, 1000, 100):  # each window of 100 keeps the 60/30/10 mix
    c = Counter((r['task'], r['slice']) for r in o[w:w + 100])
    assert abs(c[('generate', 'web')] - 60) <= 3 and abs(c[('inline', 'cli')] - 30) <= 3 \
        and abs(c[('generate', 'cli')] - 10) <= 2, (w, c)
assert [r['i'] for r in o if r['slice'] == 'web'][:5] != [0, 1, 2, 3, 4], 'shuffled within a slice'
assert order(recs, 1) != o, 'a new order per epoch'
assert order(recs, 0) == o, 'the same order for the same seed, so `--resume` can skip what was seen'
assert resume_start({'records': 900, 'per_epoch': 5600}, 4, 5600) == 900
assert resume_start({'records': 900}, 4, 5600) == 900, 'checkpoints from before per_epoch was recorded'
for bad in ({'records': 902}, {'records': 12, 'per_epoch': 8}, {'records': 12}):  # the last: an old checkpoint past epoch 1
    try:
        resume_start(bad, 4, 10); raise AssertionError(f'accepted {bad}')
    except ValueError:
        pass

assert checkpoint_name('m', 100, 5600) == 'm_epoch1_step00100'
assert checkpoint_name('m', 5600, 5600) == 'm_epoch1_step05600'
assert checkpoint_name('m', 5700, 5600) == 'm_epoch2_step00100'
print('ok')
