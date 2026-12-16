export {};
declare global {
  interface Window {
    vibeDesktop?: {
      info(): Promise<{ version: string; buildId: string; dataRoot: string; origin: string; packaged: boolean }>;
      openBundle(): Promise<void>;
      saveBundle(documentId: string): Promise<string | null>;
      checkSourceFiles(documentId: string, sourceId: string): Promise<import("../shared/source-check.js").SourceCheckReceipt | null>;
      onCommand(callback: (name: string) => void): () => void;
      onDocument(callback: (id: string) => void): () => void;
    };
  }
}
