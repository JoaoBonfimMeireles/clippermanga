#!/usr/bin/env python3
"""Parallax 2.5D do quadro de abertura de um short (opcional: MANGA_SHORT_PARALLAX=1, só o Shot 0 vertical).

Separa o personagem do fundo (rembg, modelo isnet-anime), reconstrói o fundo (cv2.inpaint) e anima as duas camadas
em velocidades diferentes. Saída: um MP4 mudo com a duração pedida, no tamanho pedido.

Códigos de saída (o Node trata qualquer um diferente de 0 como "sem parallax" e segue pelo zoompan normal):
  0  ok, MP4 escrito
  1  erro inesperado (imagem ilegível etc.)
  2  dependências ausentes (cv2, numpy, rembg, PIL)
  3  máscara ruim: quadro só de texto ou close sem fundo separável (8%..82% da imagem é o intervalo aceito)
"""
import argparse
import sys


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--output", required=True)
    ap.add_argument("--width", type=int, default=1080)
    ap.add_argument("--height", type=int, default=1920)
    ap.add_argument("--duration", type=float, required=True)
    ap.add_argument("--fps", type=int, default=30)
    a = ap.parse_args()

    try:
        import cv2
        import numpy as np
        from PIL import Image
        from rembg import new_session, remove
    except Exception:
        return 2

    try:
        pil = Image.open(a.input).convert("RGB")
        if pil.size != (a.width, a.height):
            pil = pil.resize((a.width, a.height), Image.LANCZOS)
        img = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)

        sess = new_session("isnet-anime")
        mask_img = remove(pil, session=sess, only_mask=True)
        m = np.array(mask_img.convert("L")).astype(np.float32) / 255.0
    except Exception:
        return 1

    ratio = float((m > 0.5).mean())
    if ratio < 0.08 or ratio > 0.82:
        return 3

    # máscara dilatada para o inpaint apagar a borda do personagem do fundo
    hard = (m > 0.5).astype(np.uint8) * 255
    dil = cv2.dilate(hard, np.ones((7, 7), np.uint8))
    bg = cv2.inpaint(img, dil, 7, cv2.INPAINT_TELEA)

    # overscan de 8% para não aparecer borda preta com o movimento
    H, W = a.height, a.width
    OW, OH = int(W * 1.08), int(H * 1.08)
    bg_big = cv2.resize(bg, (OW, OH), interpolation=cv2.INTER_LINEAR)
    fg_big = cv2.resize(img, (OW, OH), interpolation=cv2.INTER_LINEAR)
    alpha_big = cv2.resize(cv2.GaussianBlur(m, (5, 5), 0), (OW, OH), interpolation=cv2.INTER_LINEAR)
    alpha_big = np.clip(alpha_big, 0.0, 1.0)[..., None]

    def zoom(src, s):
        # janela centrada de tamanho (OW/s, OH/s), reamostrada para W x H
        ww, hh = OW / s, OH / s
        x0, y0 = (OW - ww) / 2.0, (OH - hh) / 2.0
        M = np.float32([[W / ww, 0, -x0 * W / ww], [0, H / hh, -y0 * H / hh]])
        return cv2.warpAffine(src, M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

    n = max(2, int(round(a.duration * a.fps)))
    writer = cv2.VideoWriter(a.output, cv2.VideoWriter_fourcc(*"mp4v"), a.fps, (W, H))
    if not writer.isOpened():
        return 1
    try:
        for k in range(n):
            u = k / (n - 1)
            s_bg = 1.04 - 0.03 * u   # fundo: anda devagar, em sentido oposto
            s_fg = 1.00 + 0.065 * u  # personagem: cresce um pouco mais
            b = zoom(bg_big, s_bg).astype(np.float32)
            f = zoom(fg_big, s_fg).astype(np.float32)
            al = zoom(alpha_big, s_fg)
            if al.ndim == 2:
                al = al[..., None]
            out = (b * (1.0 - al) + f * al).clip(0, 255).astype(np.uint8)
            writer.write(out)
    finally:
        writer.release()
    return 0


if __name__ == "__main__":
    sys.exit(main())
