import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AssistantProposalCard } from "./AssistantProposalCard";
import type { Card, FinancialGoal, FinancialScope } from "./finance";
import {
  clearAssistantHistory,
  cancelAssistantProposal,
  confirmAssistantProposal,
  editAssistantProposal,
  fetchAssistantMessages,
  ServerError,
  sendAssistantMessage,
  undoAssistantAction
} from "./serverStorage";
import type { AssistantActionProposal, AssistantMessage } from "./serverStorage";

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string; isFinal: boolean }>>;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

interface SpeechWindow extends Window {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
}

function localDateString() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function AssistantPage({
  enabled,
  writesReady,
  scope,
  categories,
  accounts,
  transferAccounts,
  goals,
  cards,
  onScopeChange,
  onDocumentChanged
}: {
  enabled: boolean;
  writesReady: boolean;
  scope: FinancialScope;
  categories: string[];
  accounts: string[];
  transferAccounts: string[];
  goals: FinancialGoal[];
  cards: Card[];
  onScopeChange: (scope: FinancialScope) => void;
  onDocumentChanged: () => Promise<void>;
}) {
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [attachmentText, setAttachmentText] = useState("");
  const [attachmentImages, setAttachmentImages] = useState<{ mimeType: string; data: string }[]>([]);
  const [attachmentName, setAttachmentName] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState("");
  const messagesRef = useRef<HTMLDivElement>(null);
  const refreshSequenceRef = useRef(0);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const shouldListenRef = useRef(false);
  const transcriptBaseRef = useRef("");
  const finalTranscriptRef = useRef("");
  const interimTranscriptRef = useRef("");

  const refresh = useCallback(async () => {
    const sequence = ++refreshSequenceRef.current;
    try {
      const history = await fetchAssistantMessages();
      if (sequence !== refreshSequenceRef.current) return;
      setMessages(history);
      setError("");
    } catch (error) {
      if (sequence === refreshSequenceRef.current) throw error;
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh().catch((loadError: unknown) => {
      setError(loadError instanceof Error ? loadError.message : "Não foi possível carregar o histórico.");
    });
  }, [enabled, refresh]);

  useEffect(() => {
    const container = messagesRef.current;
    if (container) container.scrollTop = container.scrollHeight;
  }, [messages, pendingMessage]);

  const send = async (text: string) => {
    if ((!text.trim() && !attachmentName) || busy || !enabled) return;
    refreshSequenceRef.current += 1;
    setBusy(true);
    setError("");
    const message = text.trim() || "Analise o anexo e mostre os dados financeiros identificados antes de propor qualquer gravação.";
    setPendingMessage(message);
    let sent = false;
    try {
      const effectiveScope = await sendAssistantMessage(message, localDateString(), scope, attachmentText || undefined, attachmentImages);
      sent = true;
      if (scopeRef.current === scope && effectiveScope !== scope) onScopeChange(effectiveScope);
      setDraft("");
      setAttachmentText("");
      setAttachmentImages([]);
      setAttachmentName("");
      await refresh();
    } catch (sendError) {
      const message = sendError instanceof Error ? sendError.message : "Não foi possível concluir a solicitação.";
      if (sent) {
        setError(`A mensagem foi enviada, mas não foi possível atualizar o histórico. ${message}`);
      } else if (sendError instanceof ServerError &&
          (sendError.status === 0 || sendError.status === 408 || sendError.status >= 500 || (sendError.status >= 200 && sendError.status < 300))) {
        setError(`${message} Não foi possível confirmar o envio. Confira o histórico antes de reenviar para evitar mensagens duplicadas.`);
      } else {
        setError(message);
      }
    } finally {
      setPendingMessage(null);
      setBusy(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (listening) stopVoiceInput();
    void send(draft);
  };

  const startVoiceInput = () => {
    if (listening) return;
    const speechWindow = window as SpeechWindow;
    const Constructor = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Constructor) {
      setError("Este navegador não oferece transcrição de voz. Você pode digitar a mensagem.");
      return;
    }
    const recognition = new Constructor();
    recognitionRef.current = recognition;
    transcriptBaseRef.current = draft.trim();
    finalTranscriptRef.current = "";
    interimTranscriptRef.current = "";
    recognition.lang = "pt-BR";
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      interimTranscriptRef.current = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index]?.[0];
        const transcript = result?.transcript?.trim();
        if (!transcript) continue;
        if (result.isFinal) finalTranscriptRef.current = `${finalTranscriptRef.current} ${transcript}`.trim();
      }
      interimTranscriptRef.current = Array.from(event.results)
        .map((result) => result[0])
        .filter((result) => result && !result.isFinal)
        .map((result) => result.transcript.trim())
        .filter(Boolean)
        .join(" ");
      const spokenText = `${finalTranscriptRef.current} ${interimTranscriptRef.current}`.trim();
      setDraft([transcriptBaseRef.current, spokenText].filter(Boolean).join(" "));
    };
    recognition.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      shouldListenRef.current = false;
      setError(`Não foi possível continuar a transcrição (${event.error}). Você pode revisar o texto já capturado e tentar novamente.`);
      setListening(false);
    };
    recognition.onend = () => {
      if (!shouldListenRef.current || recognitionRef.current !== recognition) return;
      window.setTimeout(() => {
        if (!shouldListenRef.current || recognitionRef.current !== recognition) return;
        try {
          recognition.start();
        } catch (restartError) {
          shouldListenRef.current = false;
          setListening(false);
          setError(restartError instanceof Error
            ? `A captura de voz foi interrompida: ${restartError.message}`
            : "A captura de voz foi interrompida. Toque em Falar para continuar.");
        }
      }, 250);
    };
    try {
      shouldListenRef.current = true;
      recognition.start();
      setListening(true);
      setError("");
    } catch (startError) {
      shouldListenRef.current = false;
      recognitionRef.current = null;
      setError(startError instanceof Error ? startError.message : "Não foi possível iniciar o microfone.");
    }
  };

  const stopVoiceInput = () => {
    shouldListenRef.current = false;
    const spokenText = `${finalTranscriptRef.current} ${interimTranscriptRef.current}`.trim();
    setDraft([transcriptBaseRef.current, spokenText].filter(Boolean).join(" "));
    setListening(false);
    recognitionRef.current?.stop();
    recognitionRef.current = null;
  };

  useEffect(() => () => {
    shouldListenRef.current = false;
    recognitionRef.current?.stop();
    recognitionRef.current = null;
  }, []);

  const loadAttachment = async (file: File) => {
    setError("");
    if (file.size > 35 * 1024 * 1024) {
      setError("O anexo excede o limite de 35 MB.");
      return;
    }
    try {
      if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
        const [pdfjsLib, worker] = await Promise.all([
          import("pdfjs-dist/legacy/build/pdf.mjs"),
          import("pdfjs-dist/legacy/build/pdf.worker.mjs?url")
        ]);
        pdfjsLib.GlobalWorkerOptions.workerSrc = worker.default;
        const pdfDocument = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
        if (pdfDocument.numPages > 8) {
          setError("O PDF pode ter no máximo 8 páginas.");
          return;
        }
        const pages: string[] = [];
        const pdfPages: { page: Awaited<ReturnType<typeof pdfDocument.getPage>>; text: string }[] = [];
        for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
          const page = await pdfDocument.getPage(pageNumber);
          const content = await page.getTextContent();
          const pageText = content.items.map((item) => "str" in item ? item.str : "").join(" ");
          pages.push(pageText);
          pdfPages.push({ page, text: pageText });
        }
        const extractedText = pages.join("\n").trim();
        if (extractedText.length > 8000) {
          setError("O texto extraído do PDF excede 8.000 caracteres. Divida o arquivo e anexe apenas as páginas necessárias.");
          return;
        }
        const imagePages = pdfPages.filter((item) => item.text.trim().length < 120);
        const images: { mimeType: string; data: string }[] = [];
        for (const { page } of imagePages) {
          const originalViewport = page.getViewport({ scale: 1 });
          const scale = Math.min(1, 1200 / originalViewport.width, 1600 / originalViewport.height);
          const viewport = page.getViewport({ scale });
          const canvas = window.document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const context = canvas.getContext("2d");
          if (!context) throw new Error("Não foi possível preparar a imagem da página do PDF.");
          await page.render({ canvasContext: context, viewport }).promise;
          const blob = await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Não foi possível converter uma página do PDF.")), "image/jpeg", 0.72);
          });
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error("Não foi possível ler uma página do PDF."));
            reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Formato da página do PDF inválido."));
            reader.readAsDataURL(blob);
          });
          const separator = dataUrl.indexOf(",");
          if (separator < 0) throw new Error("Formato da página do PDF inválido.");
          images.push({ mimeType: "image/jpeg", data: dataUrl.slice(separator + 1) });
          if (images.reduce((sum, image) => sum + image.data.length, 0) > 49_000_000) {
            throw new Error("As páginas digitalizadas excedem o limite de envio. Reduza o número de páginas do PDF.");
          }
        }
        setAttachmentText(extractedText);
        setAttachmentImages(images);
      } else if (["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
        const bitmap = await createImageBitmap(file);
        const scale = Math.min(1, 2400 / bitmap.width, 2400 / bitmap.height);
        const canvas = window.document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext("2d");
        if (!context) {
          bitmap.close();
          throw new Error("Não foi possível preparar a imagem selecionada.");
        }
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        const blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Não foi possível reduzir a imagem selecionada.")), "image/jpeg", 0.82);
        });
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error("Não foi possível ler a imagem selecionada."));
          reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Formato da imagem inválido."));
          reader.readAsDataURL(blob);
        });
        const separator = dataUrl.indexOf(",");
        if (separator < 0) throw new Error("Formato da imagem inválido.");
        setAttachmentImages([{ mimeType: "image/jpeg", data: dataUrl.slice(separator + 1) }]);
        setAttachmentText("");
      } else if (/\.(txt|csv|json)$/i.test(file.name)) {
        const text = await file.text();
        if (text.length > 8000) {
          setError("O arquivo excede 8.000 caracteres. Divida o arquivo e anexe apenas os dados necessários.");
          return;
        }
        setAttachmentText(text);
        setAttachmentImages([]);
      } else {
        setError("Anexe um PDF com texto, imagem PNG/JPG/WebP ou arquivo TXT/CSV/JSON.");
        return;
      }
      setAttachmentName(file.name);
    } catch (attachmentError) {
      setError(attachmentError instanceof Error ? attachmentError.message : "Não foi possível ler o arquivo selecionado.");
    }
  };

  const runAction = async (action: () => Promise<unknown>, refreshDocument = false) => {
    setBusy(true);
    setError("");
    try {
      await action();
      if (refreshDocument) await onDocumentChanged();
      await refresh();
      return true;
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Não foi possível concluir a ação.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveEditedProposal = (id: string, proposal: AssistantActionProposal): Promise<boolean> =>
    runAction(() => editAssistantProposal(id, proposal));

  const clearHistory = async () => {
    if (!messages.length || busy) return;
    if (!window.confirm("Limpar todo o histórico do chat? Movimentações já confirmadas e seus registros de auditoria serão preservados.")) return;
    refreshSequenceRef.current += 1;
    setBusy(true);
    setError("");
    try {
      await clearAssistantHistory();
      setMessages([]);
    } catch (clearError) {
      setError(clearError instanceof Error ? clearError.message : "Não foi possível limpar o histórico do chat.");
    } finally {
      setBusy(false);
    }
  };

  if (!enabled) {
    return <section className="assistant-disabled panel">
      <h2>Assistente disponível na versão conectada</h2>
      <p>Entre no ACSALE pelo servidor para usar o histórico persistente, as consultas e as propostas de lançamento.</p>
    </section>;
  }

  return <section className="assistant-panel panel">
    <div className="assistant-disclosure">
      <span aria-hidden="true">ⓘ</span>
      <p>O contexto financeiro respeita a aba selecionada ({scope === "personal" ? "Minhas" : scope === "partner" ? "Acsa" : "Juntos"}). O histórico do chat e as imagens enviadas são compartilhados com a Morph e entre quem usa este login; as abas organizam os dados, mas não são uma barreira de privacidade. PDFs e arquivos de texto são extraídos localmente. Respostas podem conter erros. O assistente não acessa bancos nem executa pagamentos. Um anexo só é enviado quando você enviar a mensagem.</p>
    </div>
    <div className="assistant-quick-actions" aria-label="Perguntas rápidas">
      <button type="button" disabled={busy || listening} onClick={() => setDraft("Registrar uma entrada: ")}>＋ Registrar entrada</button>
      <button type="button" disabled={busy || listening} onClick={() => setDraft("Registrar uma saída: ")}>− Registrar saída</button>
      <button type="button" disabled={busy || listening} onClick={() => void send("Quais contas vencem nos próximos sete dias?")}>Contas da semana</button>
      <button type="button" disabled={busy || listening} onClick={() => void send("Como está o progresso das minhas metas?")}>Como está a meta?</button>
      <button type="button" className="assistant-clear-history" disabled={busy || messages.length === 0} onClick={() => void clearHistory()}>Limpar histórico</button>
    </div>
    <div ref={messagesRef} className="assistant-messages" aria-live="polite">
      {messages.length === 0 && !pendingMessage && <div className="assistant-empty">
        <span className="assistant-mark">✦</span>
        <h2>Seu assistente financeiro</h2>
        <p>Pergunte sobre saldos, metas, vencimentos ou histórico. Para registrar algo, a proposta aparece para sua confirmação antes de salvar.</p>
      </div>}
      {messages.map((message) => <article key={message.id} className={`assistant-message ${message.role === "user" ? "assistant-user-message" : "assistant-reply-message"}`}>
        <div className="assistant-message-label">{message.role === "user" ? "Você" : "Assistente"}<time>{new Date(message.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</time></div>
        <p>{message.content}</p>
        {message.proposals.map((record) => <AssistantProposalCard
          key={record.proposalId}
          record={record}
          busy={busy}
          writesReady={writesReady}
          categories={categories}
          accounts={accounts}
          transferAccounts={transferAccounts}
          goals={goals}
          cards={cards}
          onConfirm={(id) => void runAction(() => confirmAssistantProposal(id), true)}
          onCancel={(id) => void runAction(() => cancelAssistantProposal(id))}
          onEdit={saveEditedProposal}
          onUndo={(id) => void runAction(() => undoAssistantAction(id), true)}
          onInvalid={setError}
        />)}
      </article>)}
      {pendingMessage && <>
        <article className="assistant-message assistant-user-message">
          <div className="assistant-message-label">Você</div>
          <p>{pendingMessage}</p>
        </article>
        <div className="assistant-message assistant-reply-message" role="status">Aguardando resposta do assistente...</div>
      </>}
    </div>
    {error && <div className="assistant-error" role="alert">
      {error}{" "}
      <button type="button" className="text-button" disabled={busy} onClick={() => {
        void refresh().catch((loadError: unknown) => {
          setError(loadError instanceof Error ? loadError.message : "Não foi possível carregar o histórico.");
        });
      }}>Atualizar histórico</button>
    </div>}
    {attachmentName && <div className="assistant-attachment"><span>📎 {attachmentName} — {attachmentImages.length ? `${attachmentImages.length} imagem(ns) pronta(s) para análise pela Morph` : "conteúdo extraído localmente"}; aguardando envio.</span><button type="button" onClick={() => { setAttachmentName(""); setAttachmentText(""); setAttachmentImages([]); }}>Remover</button></div>}
    <form className="assistant-composer" onSubmit={handleSubmit}>
      <textarea value={draft} maxLength={4000} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.nativeEvent.isComposing) {
          event.preventDefault();
          if (!event.repeat) event.currentTarget.form?.requestSubmit();
        }
      }} placeholder={listening ? "Transcrição em andamento... fale ou toque em Parar quando terminar." : "Escreva sua pergunta ou o que deseja registrar..."} aria-label="Mensagem para o assistente" disabled={busy} readOnly={listening} />
      <div className="assistant-composer-actions">
        <label className="assistant-tool-button">＋ Anexar arquivo<input type="file" accept=".txt,.csv,.json,.pdf,image/jpeg,image/png,image/webp,application/pdf,text/plain,text/csv,application/json" disabled={busy} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void loadAttachment(file); }} /></label>
        {listening
          ? <button type="button" className="assistant-tool-button assistant-stop-listening" disabled={busy} onClick={stopVoiceInput}>■ Parar de ouvir</button>
          : <button type="button" className="assistant-tool-button" disabled={busy} onClick={startVoiceInput}>🎙 Falar</button>}
        <span className="assistant-composer-spacer" />
        <button type="submit" className="button button-primary" disabled={busy || (!draft.trim() && !attachmentName)}>{busy ? "Aguarde..." : "Enviar"}</button>
      </div>
      <small>{listening ? "Transcrição contínua ativa; o texto aparece enquanto você fala. Toque em Parar de ouvir e depois em Enviar quando terminar." : "Enter envia a mensagem; Shift+Enter insere uma nova linha. A transcrição continua até você parar."}</small>
    </form>
  </section>;
}
