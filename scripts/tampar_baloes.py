"""Tampa de branco o texto de BALÕES e CAIXAS DE NARRAÇÃO, mantendo o contorno. Conteúdo da cena (ficha, placa,
tela de celular, onomatopeia sobre o desenho) fica como está. Nunca mexe na página original.

Uso: python tampar_baloes.py <pasta_do_modelo> <lista.json>
lista.json: [["<página original>", "<destino>"], ...]. Linhas "PROGRESSO <0..1> <texto>" alimentam a barra do app.
"""
import json
import os
import shutil
import sys
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image
from transformers import AutoImageProcessor, AutoModelForObjectDetection

DEV = "cuda" if torch.cuda.is_available() else "cpu"
LIMIAR = 0.35


def area(b):
    return max(0, b[2] - b[0]) * max(0, b[3] - b[1])


def inter(a, b):
    return area([max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])])


@torch.no_grad()
def detectar(img, proc, det):
    """Detecta em fatias (as páginas são tiras altas) e junta as caixas repetidas."""
    w, h = img.size
    alto = min(h, round(w * 1.4))
    topos = sorted({min(t, h - alto) for t in range(0, h, max(1, alto // 2))})
    achados = []
    for t in topos:
        x = proc(images=img.crop((0, t, w, t + alto)), return_tensors="pt").to(DEV)
        r = proc.post_process_object_detection(det(**x), target_sizes=[(alto, w)], threshold=LIMIAR)[0]
        for s, c, b in zip(r["scores"].tolist(), r["labels"].tolist(), r["boxes"].tolist()):
            achados.append((s, det.config.id2label[c], [b[0], b[1] + t, b[2], b[3] + t]))
    juntos = []
    for s, c, b in sorted(achados, reverse=True):
        for j in juntos:
            if j[1] == c and inter(b, j[2]) > 0.6 * min(area(b), area(j[2])):
                j[2] = [min(b[0], j[2][0]), min(b[1], j[2][1]), max(b[2], j[2][2]), max(b[3], j[2][3])]
                break
        else:
            juntos.append([s, c, b])
    return [(c, [max(0, round(b[0])), max(0, round(b[1])), min(w, round(b[2])), min(h, round(b[3]))]) for _, c, b in juntos]


def dilatar(m):
    return F.max_pool2d(m[None, None].float(), 3, 1, 1)[0, 0] > 0.5


def inundar(semente, permitido):
    m = semente & permitido
    while True:
        antes = int(m.sum())
        for _ in range(16):
            m = dilatar(m) & permitido
        if int(m.sum()) == antes:
            return m


def miolo(rgb, caixa, texto, cor):
    """Miolo de um balão BRANCO ou PRETO liso, com as letras tapadas. None se houver qualquer dúvida."""
    H, W = rgb.shape[1:]
    x0, y0, x1, y1 = caixa
    X0, Y0, X1, Y1 = max(0, x0 - 8), max(0, y0 - 8), min(W, x1 + 8), min(H, y1 + 8)
    c = rgb[:, Y0:Y1, X0:X1]
    dentro = torch.zeros(c.shape[1:], dtype=torch.bool, device=DEV)
    tx0, ty0, tx1, ty1 = texto
    dentro[max(0, ty0 - Y0 - 3):max(0, ty1 - Y0 + 3), max(0, tx0 - X0 - 3):max(0, tx1 - X0 + 3)] = True
    if not dentro.any():
        return None
    m = inundar(dentro, (c - cor[:, None, None]).abs().amax(0) < 0.12)
    beira = torch.zeros_like(m)
    beira[0], beira[-1], beira[:, 0], beira[:, -1] = True, True, True, True
    vazou = float(m[beira].float().mean())  # encostou na borda da caixa: não há contorno segurando
    m = ~inundar(beira, ~m)
    cheio = float(m.sum()) / max(1, area(caixa))
    if vazou > 0.15 or not 0.45 <= cheio <= 1.1:
        return None
    out = torch.zeros((H, W), dtype=torch.bool, device=DEV)
    out[Y0:Y1, X0:X1] = m
    return out


def oval_branco(rgb, caixa):
    """Balão branco em que o texto quase encosta no contorno (a volta do texto pega o desenho): decide pelo oval de
    dentro da caixa do balão, que tem de ser só branco e letra preta. Degradê e cor não passam."""
    H, W = rgb.shape[1:]
    x0, y0, x1, y1 = caixa
    X0, Y0, X1, Y1 = max(0, x0 - 8), max(0, y0 - 8), min(W, x1 + 8), min(H, y1 + 8)
    c = rgb[:, Y0:Y1, X0:X1]
    yy = torch.arange(Y0, Y1, device=DEV)[:, None].float()
    xx = torch.arange(X0, X1, device=DEV)[None, :].float()
    oval = ((xx - (x0 + x1) / 2) / (0.43 * (x1 - x0))) ** 2 + ((yy - (y0 + y1) / 2) / (0.43 * (y1 - y0))) ** 2 <= 1
    p = c[:, oval]
    if p.shape[1] < 100:
        return None
    claro, escuro = p.amin(0), p.amax(0)
    branco = claro > 0.93
    if float(branco.float().mean()) < 0.6 or float(((escuro - claro) > 0.2).float().mean()) > 0.02 or float((~branco & (escuro > 0.35)).float().mean()) > 0.18:
        return None
    perto = c.amin(0) > 0.88
    m = inundar(oval, perto)
    beira = torch.zeros_like(m)
    beira[0], beira[-1], beira[:, 0], beira[:, -1] = True, True, True, True
    vazou = float(m[beira].float().mean())
    m = ~inundar(beira, ~m)
    if vazou > 0.15 or not 0.45 <= float(m.sum()) / max(1, area(caixa)) <= 1.1:
        return None
    out = torch.zeros((H, W), dtype=torch.bool, device=DEV)
    out[Y0:Y1, X0:X1] = m
    return out


def volta_lisa(rgb, b, folga=14):
    """Cor em volta do texto, se for um branco ou preto liso (sarjeta, balão ou caixa de narração). Senão, None.
    Papel, tela e cenário não passam: têm cor própria ou desenho em volta."""
    H, W = rgb.shape[1:]
    x0, y0, x1, y1 = b
    X0, Y0, X1, Y1 = max(0, x0 - folga), max(0, y0 - folga), min(W, x1 + folga), min(H, y1 + folga)
    volta = torch.ones((Y1 - Y0, X1 - X0), dtype=torch.bool, device=DEV)
    volta[y0 - Y0:y1 - Y0, x0 - X0:x1 - X0] = False
    if int(volta.sum()) < 50:
        return None
    p = rgb[:, Y0:Y1, X0:X1][:, volta]
    cor = p.median(1).values
    liso = float(((p - cor[:, None]).abs().amax(0) < 0.06).float().mean()) > 0.92
    neutro = float(cor.max() - cor.min()) < 0.05 and (float(cor.min()) > 0.95 or float(cor.max()) < 0.05)
    return cor if liso and neutro else None


def sem_cor(rgb, b):
    """Texto preto/branco/cinza (fala e narração). Título da obra e letreiro colorido não passam."""
    x0, y0, x1, y1 = b
    p = rgb[:, y0:y1, x0:x1].flatten(1)
    return p.shape[1] > 0 and float(((p.amax(0) - p.amin(0)) > 0.25).float().mean()) < 0.04


def tampar(rgb, achados):
    out = rgb.clone()

    def pintar(b, cor, f):
        out[:, max(0, b[1] - f):b[3] + f, max(0, b[0] - f):b[2] + f] = cor[:, None, None]

    # o detector às vezes marca o mesmo texto como solto E como balão (ficha na mão de um personagem, narração no
    # preto): nesse caso vale a regra do texto solto, que só apaga sobre branco ou preto liso
    soltos = [b for c, b in achados if c == "text_free"]
    duvida = [b for c, b in achados if c == "text_bubble" and any(inter(b, s) > 0.6 * area(b) for s in soltos)]
    achados = [(c, b) for c, b in achados if c == "text_free" or not any(inter(d, b) > 0.6 * area(d) for d in duvida)]
    baloes = [b for c, b in achados if c == "bubble"]
    textos = [b for c, b in achados if c == "text_bubble"]
    # só mexe com 100% de certeza: fundo do texto branco ou preto liso (degradê e cor ficam como estão), balão fechado e
    # nenhuma letra de fora. Senão o balão inteiro fica como veio, com o texto
    for b in baloes:
        meus = [t for t in textos if inter(t, b) > 0.5 * area(t)]
        cores = [volta_lisa(rgb, t, 6) for t in meus]
        if not meus:
            continue
        if any(c is None for c in cores) or any((c - cores[0]).abs().max() > 0.1 for c in cores):
            forma = oval_branco(rgb, b)
            if forma is not None and all(float(forma[t[1]:t[3], t[0]:t[2]].float().mean()) >= 0.9 for t in meus):
                out[:, forma] = 1.0
            continue
        forma = miolo(rgb, b, meus[0], cores[0])
        if forma is not None and all(float(forma[t[1]:t[3], t[0]:t[2]].float().mean()) >= 0.99 for t in meus):
            out[:, forma] = 1.0
        elif float(cores[0].min()) > 0.95:
            # balões emendados ou abertos no branco: branco sobre branco não deixa marca, tampa só a caixa do texto
            for t in meus:
                pintar(t, cores[0].new_ones(3), 3)
    # texto sem balão (narração solta): só em branco ou preto liso, e some na cor do fundo
    for c, b in achados:
        if c == "bubble" or (c == "text_bubble" and any(inter(b, o) > 0.5 * area(b) for o in baloes)):
            continue
        cor = volta_lisa(rgb, b)
        if cor is not None and sem_cor(rgb, b):
            pintar(b, cor, 3)
    return out


def main():
    modelo = Path(sys.argv[1])
    lista = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
    proc = AutoImageProcessor.from_pretrained(modelo)
    det = AutoModelForObjectDetection.from_pretrained(modelo).to(DEV).eval()
    for n, (origem, destino) in enumerate(lista, 1):
        destino = Path(destino)
        destino.parent.mkdir(parents=True, exist_ok=True)
        tmp = destino.with_name(f"{destino.stem}.tmp{destino.suffix}")
        try:
            img = Image.open(origem).convert("RGB")
            rgb = torch.from_numpy(np.asarray(img).copy()).permute(2, 0, 1).float().to(DEV) / 255
            out = tampar(rgb, detectar(img, proc, det))
            if torch.equal(out, rgb):
                shutil.copyfile(origem, tmp)
            else:
                Image.fromarray((out.permute(1, 2, 0).cpu().numpy() * 255).round().astype(np.uint8)).save(tmp, quality=95)
            os.replace(tmp, destino)
        except OSError as e:
            print("sem imagem", origem, e, file=sys.stderr)
        print(f"PROGRESSO {n / len(lista):.3f} Tampando balões: página {n} de {len(lista)}", flush=True)


if __name__ == "__main__":
    main()
