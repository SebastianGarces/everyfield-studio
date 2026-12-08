import sys, json, wave, numpy as np, torch
from transformers import Wav2Vec2ForCTC, Wav2Vec2Processor
M="facebook/wav2vec2-base-960h"; p=Wav2Vec2Processor.from_pretrained(M); m=Wav2Vec2ForCTC.from_pretrained(M).eval()
inv={v:k for k,v in p.tokenizer.get_vocab().items()}
for arg in sys.argv[1:]:
    path,a,b=arg.split(":"); a=float(a); b=float(b)
    with wave.open(path) as w: x=np.frombuffer(w.readframes(w.getnframes()),dtype=np.int16).astype(np.float32)/32768
    seg=x[int(a*16000):int(b*16000)]
    with torch.inference_mode(): lp=torch.log_softmax(m(p(seg,sampling_rate=16000,return_tensors="pt").input_values).logits[0],-1).numpy()
    ids=lp.argmax(-1); out=[]; prev=-1
    for t,i in enumerate(ids):
        if i!=prev and inv[i]!="<pad>": out.append(f"{inv[i]}@{a+t*0.02:.2f}" if inv[i]=="|" or prev in (-1,) or inv[prev] in ("<pad>","|") else inv[i])
        prev=i
    print(path, a, b, " ".join(out).replace(" |@", " |@"))
