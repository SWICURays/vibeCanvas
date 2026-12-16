export interface SourceFileCheck {
  declaredPath: string;
  expectedSha256: string;
  selectedPath?: string;
  actualSha256?: string;
  status: "unchanged" | "changed" | "not-selected";
}
export interface SourceCheckReceipt { sourceId: string; checkedAt: string; files: SourceFileCheck[] }
