export interface ReleaseEntry {
  version: string;
  date: string;
  title: string;
  changes: string[];
}
export interface ReleaseInfo {
  product: "Helm";
  version: string;
  releases: ReleaseEntry[];
}
