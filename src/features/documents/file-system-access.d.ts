// https://wicg.github.io/file-system-access/ is not in lib.dom.

interface FileSystemPermission {
  readonly mode: "read" | "readwrite";
}

interface FileSystemHandle {
  queryPermission?(permission: FileSystemPermission): Promise<PermissionState>;
  requestPermission?(permission: FileSystemPermission): Promise<PermissionState>;
}

interface FilePickerType {
  readonly description: string;
  readonly accept: Readonly<Record<string, readonly string[]>>;
}

declare function showOpenFilePicker(options: {
  readonly types: readonly FilePickerType[];
}): Promise<[FileSystemFileHandle]>;
declare function showSaveFilePicker(options: {
  readonly suggestedName: string;
  readonly types: readonly FilePickerType[];
}): Promise<FileSystemFileHandle>;

interface DataTransferItem {
  /** Only Chromium has it. Call it before the end of the event. */
  getAsFileSystemHandle?(): Promise<FileSystemHandle | null>;
}
