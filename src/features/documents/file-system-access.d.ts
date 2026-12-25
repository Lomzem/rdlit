// https://wicg.github.io/file-system-access/ is not in lib.dom.

interface FileSystemPermission {
  readonly mode: "read" | "readwrite";
}

interface FileSystemHandle {
  queryPermission?(permission: FileSystemPermission): Promise<PermissionState>;
  requestPermission?(permission: FileSystemPermission): Promise<PermissionState>;
}

declare function showOpenFilePicker(): Promise<[FileSystemFileHandle]>;
declare function showSaveFilePicker(options: {
  readonly suggestedName: string;
}): Promise<FileSystemFileHandle>;
