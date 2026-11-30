// Affiche un coût de mana "{2}{U}{U}" sous forme de pastilles.
export function Mana({ cost }: { cost: string }) {
  const symbols = cost.match(/\{[^}]+\}/g) ?? [];
  if (!cost) return null;
  return (
    <span className="mana">
      {symbols.map((s, i) => {
        const sym = s.slice(1, -1);
        const cls = /^[WUBRGC]$/.test(sym) ? `pip pip-${sym}` : sym.includes("/") ? "pip pip-hybrid" : "pip pip-generic";
        return (
          <span key={i} className={cls} title={sym}>
            {sym.replace("/P", "ᵖ").replace("/", "")}
          </span>
        );
      })}
    </span>
  );
}

export function ColorPips({ colors }: { colors: string[] }) {
  if (!colors.length) return <span className="pip pip-C" title="Incolore">◇</span>;
  return (
    <span className="mana">
      {colors.map((c) => (
        <span key={c} className={`pip pip-${c}`} />
      ))}
    </span>
  );
}
