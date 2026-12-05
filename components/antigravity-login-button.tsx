'use client';
// Botão do topo que abre o login do Antigravity usado na leitura das páginas (`agy acp --login`).
export function AntigravityLoginButton() {
  const login = async () => {
    if (!confirm('Abrir o login do Antigravity? Uma janela de terminal vai abrir neste computador; escolha a conta no navegador.')) return;
    const r = await fetch('/api/antigravity-login', { method: 'POST' }).catch(() => null);
    if (!r?.ok) alert(r ? await r.text() : 'Não consegui falar com o app.');
  };
  return (
    <button className="btn ml-2 shrink-0 px-2 py-0.5 text-xs" title="Roda agy acp --login: define a conta que lê as páginas" onClick={() => void login()}>
      🔑 Logar no Antigravity
    </button>
  );
}
