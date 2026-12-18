import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchAssistantMessages, fetchDocument, sendAssistantMessage, ServerError } from "./serverStorage";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("server response handling", () => {
  it("reports an HTML gateway error without exposing its contents", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<!DOCTYPE html><html>gateway details</html>", {
      status: 502, headers: { "Content-Type": "text/html" }
    })));
    await expect(sendAssistantMessage("teste", "2026-12-18", "personal")).rejects.toMatchObject({
      message: "O servidor está temporariamente indisponível. (HTTP 502)", status: 502
    });
  });

  it("rejects HTML returned with success status instead of treating it as success", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<!DOCTYPE html><html></html>", {
      status: 200, headers: { "Content-Type": "text/html" }
    })));
    await expect(sendAssistantMessage("teste", "2026-12-18", "personal")).rejects.toMatchObject({
      message: "O servidor retornou uma resposta inesperada. (HTTP 200)", status: 200
    });
  });

  it("preserves JSON API errors and their status", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "Limite atingido." }), {
      status: 429, headers: { "Content-Type": "application/json" }
    })));
    await expect(fetchAssistantMessages()).rejects.toMatchObject({ message: "Limite atingido.", status: 429 });
  });

  it("identifies non-JSON session errors and network failures", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("<html>login</html>", { status: 401 }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchDocument()).rejects.toMatchObject({ message: "Sua sessão expirou. Entre novamente. (HTTP 401)", status: 401 });
    await expect(fetchDocument()).rejects.toMatchObject({ message: "Não foi possível conectar ao servidor. Verifique sua conexão.", status: 0 });
  });

  it("returns valid responses and reports invalid JSON even when marked as JSON", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ messages: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response("{", { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchAssistantMessages()).resolves.toEqual([]);
    await expect(fetchAssistantMessages()).rejects.toBeInstanceOf(ServerError);
  });
});
