import type { Reason } from "#features/base";

const FACTS: Readonly<Record<Reason, string>> = {
  "permission-prompt": "Folder access denied",
  "permission-denied": "Folder access denied",
  "unsupported-browser": "Browser cannot open folders",
  "folder-missing": "Folder not found",
  "file-outside": "File not in folder",
  "no-repository": "No Git repository",
  linked: "Linked repository",
  sha256: "SHA-256 repository",
  reftable: "Reftable repository",
  "unsupported-format": "Unknown Git format",
  "included-settings": "Included Git settings",
  grafts: "Grafted history",
  "too-large": "Too large",
  damaged: "Damaged repository",
  "missing-object": "Object not in repository",
  changed: "Repository keeps changing",
  unreadable: "Repository not readable",
  "no-commits": "No commits",
  "unknown-version": "Version not found",
  "ambiguous-version": "Ambiguous commit",
  "not-in-version": "File not in version",
  "not-a-file": "Not a file",
  "lfs-pointer": "Git LFS pointer",
  "not-utf8": "Not UTF-8",
  failed: "Git reader stopped",
};

export function factOf(reason: Reason) {
  return FACTS[reason];
}
