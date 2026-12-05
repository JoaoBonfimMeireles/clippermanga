# Teste isolado: enquadra com o modelo local sem tocar em projeto nenhum.
# Uso: python computador.py aprender <treino.json>      (ajusta o modelo geral e salva pesos.pt nesta pasta)
#      python computador.py enquadrar <linhas.json> <saida.json>
import json, random, shutil, sys, tempfile
from pathlib import Path

MODELO = Path(r"J:\proprio\modelo-recorte")
sys.path.insert(0, str(MODELO))
import torch
import aplicar as A
import treinar as T

HERE = Path(__file__).parent


def main():
    random.seed(1), torch.manual_seed(1)
    T.CACHE = Path(tempfile.mkdtemp(prefix="teste-recorte-"))
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    net = T.Net().to(dev)
    try:
        data = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
        if sys.argv[1] == "aprender":
            net.load_state_dict(torch.load(MODELO / "modelo.pt", weights_only=True, map_location=dev))
            info = A.learn(net, T.prepare(data), dev)
            torch.save(net.state_dict(), HERE / "pesos.pt")
            (HERE / "aprendizado.json").write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")
            print(info)
            return
        net.load_state_dict(torch.load(HERE / "pesos.pt", weights_only=True, map_location=dev))
        for r in data:
            r["after"] = r["before"]
        rows = T.prepare(data)
        pred = T.predict(net, rows, dev)[0]
        clamp = lambda z: min(1.0, max(0.0, z))
        out = {}
        for r, q in zip(rows, pred.tolist()):
            top, h = T.window(r)
            out[r["shotId"]] = {"x0": clamp(q[0]), "y0": clamp(top + q[1] * h), "x1": clamp(q[2]), "y1": clamp(top + q[3] * h)}
        Path(sys.argv[3]).write_text(json.dumps(out), encoding="utf-8")
    finally:
        shutil.rmtree(T.CACHE, ignore_errors=True)


if __name__ == "__main__":
    main()
