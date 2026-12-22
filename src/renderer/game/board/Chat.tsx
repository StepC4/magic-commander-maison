// Chat en jeu (parties en réseau) : fenêtre repliable, messages rapides, pastille de messages non lus.
import { useEffect, useRef, useState } from "react";
import { CHAT_MAX, QUICK_CHAT, type ChatMessage } from "../../net/protocol.ts";
import type { NetSession } from "../../net/session.ts";

export function Chat({ net }: { net: NetSession }) {
  const [log, setLog] = useState<ChatMessage[]>(net.chatLog);
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [text, setText] = useState("");
  const openRef = useRef(open);
  openRef.current = open;
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(
    () =>
      net.chat.on((m) => {
        setLog((l) => [...l.slice(-99), m]);
        if (!openRef.current && m.seat !== net.seat) setUnread((n) => n + 1);
      }),
    [net],
  );
  useEffect(() => {
    if (open) {
      setUnread(0);
      endRef.current?.scrollIntoView?.({ block: "end" });
    }
  }, [open, log]);

  const send = (t: string) => {
    if (t.trim()) net.sendChat(t);
    setText("");
  };

  if (!open)
    return (
      <button className="chat-toggle" onClick={() => setOpen(true)} title="Ouvrir le chat">
        💬 Chat{unread > 0 && <span className="chat-badge">{unread}</span>}
      </button>
    );
  return (
    <div className="chat-box">
      <div className="chat-head">
        <b>💬 Chat</b>
        <button onClick={() => setOpen(false)} title="Réduire">✕</button>
      </div>
      <div className="chat-log">
        {log.length === 0 && <div className="muted small-text">Aucun message pour l'instant.</div>}
        {log.map((m, i) => (
          <div key={i} className={m.seat === net.seat ? "chat-line mine" : "chat-line"}>
            <b>{m.name} :</b> {m.text}
          </div>
        ))}
        <div ref={endRef} />
      </div>
      <div className="chat-quick">
        {QUICK_CHAT.map((q) => (
          <button key={q} onClick={() => send(q)}>{q}</button>
        ))}
      </div>
      <form
        className="chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <input value={text} maxLength={CHAT_MAX} placeholder="Écrire un message…" onChange={(e) => setText(e.target.value)} />
        <button className="primary" type="submit">Envoyer</button>
      </form>
    </div>
  );
}
