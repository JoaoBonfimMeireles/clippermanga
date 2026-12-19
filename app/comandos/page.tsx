'use client';
// Painel dos comandos: o que cada atalho faz e a troca da tecla.
import { useEffect, useState } from 'react';
import { CropStep } from '@/components/focus-editor';
import { COMMANDS, RESERVED, codeOf, comboOf, keyName, readKeys, saveKeys, type CommandId } from '@/lib/hotkeys';

const FIXED: [string, string][] = [
  ['Ctrl + Y ou Ctrl + Shift + Z', 'Refazer'],
  ['Ctrl + rolagem', 'Zoom na página, na prévia ou nas imagens das dúvidas'],
  ['Shift + rolagem (na prévia)', 'Recorte mais alto ou mais baixo'],
  ['Alt + rolagem (na prévia)', 'Recorte mais largo ou mais estreito'],
  ['Arrastar com o botão esquerdo', 'Desenhar ou ajustar o recorte da parte'],
  ['Arrastar com o botão direito', 'Marcar um recorte para usar em outra parte'],
  ['Espaço, →, ↓, Enter, Page Down ou rolar para baixo', 'Gravando a narração: avançar (nesse momento valem estas, não as de cima)'],
  ['Esc', 'Parar a gravação ou fechar a janela aberta'],
];

export default function Comandos() {
  const [keys, setKeys] = useState<Record<CommandId, string> | null>(null);
  const [waiting, setWaiting] = useState<CommandId | null>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => setKeys(readKeys()), []);
  useEffect(() => {
    if (!waiting || !keys) return;
    const k = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') return setWaiting(null);
      // só o desfazer aceita Ctrl + tecla: o Ctrl sozinho é o começo da combinação, espera a segunda tecla
      const combos = waiting === 'undo';
      if (combos && /^(Control|Meta)/.test(e.code)) return;
      const code = combos ? comboOf(e) : codeOf(e);
      if (combos && /^Ctrl\+(KeyY|Shift)$/.test(code)) return setMsg('Essa combinação já é do Refazer. Escolha outra (Esc cancela).');
      if (RESERVED.test(e.code) || !codeOf(e) || (!combos && (e.ctrlKey || e.metaKey))) return setMsg('Essa tecla não pode ser usada. Escolha outra (Esc cancela).');
      const next = { ...keys, [waiting]: code };
      // tecla já em uso: os dois comandos trocam de tecla, para nenhum ficar sem atalho
      const other = COMMANDS.find((c) => c.id !== waiting && keys[c.id] === code);
      // Ctrl + tecla só serve ao desfazer: não dá para passar a combinação ao outro comando
      if (other && keys[waiting].startsWith('Ctrl+')) return setMsg(`${keyName(code)} já é de "${other.label}". Escolha outra tecla ou troque a desse comando antes.`);
      if (other) next[other.id] = keys[waiting];
      saveKeys(next);
      setKeys(next);
      setMsg(other ? `${keyName(code)} já era de "${other.label}", que passou para ${keyName(keys[waiting])}.` : 'Salvo.');
      setWaiting(null);
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [waiting, keys]);
  if (!keys) return null;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">Comandos</h1>
          <p className="text-sm text-muted-foreground">Clique em Trocar e aperte a nova tecla. Vale na hora para todos os editores neste navegador.</p>
        </div>
        <button className="btn" onClick={() => { saveKeys(null); setKeys(readKeys()); setWaiting(null); setMsg('Teclas padrão restauradas.'); }}>Restaurar padrão</button>
      </div>
      <p className="min-h-5 text-sm text-primary" role="status">{msg}</p>
      {[...new Set(COMMANDS.map((c) => c.group))].map((g) => (
        <section key={g} className="space-y-2 rounded-lg border bg-card p-3">
          <h2 className="font-medium">{g}</h2>
          {COMMANDS.filter((c) => c.group === g).map((c) => (
            <div key={c.id} className="flex items-center gap-3 border-t pt-2 text-sm">
              <div className="min-w-0 flex-1">
                <p>{c.label}</p>
                <p className="text-xs text-muted-foreground">{c.help}</p>
              </div>
              <kbd className="min-w-20 rounded border bg-background px-2 py-1 text-center font-mono text-xs">{waiting === c.id ? '…' : keyName(keys[c.id])}</kbd>
              <button className="btn w-40 px-2 py-1 text-xs" onClick={(e) => { e.currentTarget.blur(); setMsg(''); setWaiting(waiting === c.id ? null : c.id); }}>{waiting === c.id ? 'Aperte a tecla (Esc)' : 'Trocar'}</button>
            </div>
          ))}
          {g === 'Recorte' && <div className="border-t pt-2"><CropStep /></div>}
        </section>
      ))}
      <section className="space-y-2 rounded-lg border bg-card p-3">
        <h2 className="font-medium">Fixos (não dá para trocar)</h2>
        {FIXED.map(([k, what]) => (
          <div key={k} className="flex flex-wrap justify-between gap-2 border-t pt-2 text-sm">
            <span>{what}</span>
            <kbd className="font-mono text-xs text-muted-foreground">{k}</kbd>
          </div>
        ))}
      </section>
    </div>
  );
}
