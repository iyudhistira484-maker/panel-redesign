import { FileBatch } from "./file-batch";
import { useEffect, useRef, useState } from "react";
import type { Locale } from "./i18n";
import { Button } from "./ui";

type Entry = {
  name: string;
  directory: boolean;
  size: number;
  movable?: boolean;
  children?: string[];
};
export function ServerFiles({ id, locale }: { id: string; locale: Locale }) {
  const en = locale === "en";
  const [path, setPath] = useState<string[]>([]);
  const [items, setItems] = useState<Entry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [preview, setPreview] = useState<{
    name: string;
    text: string;
    version: string;
  } | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<
    "saved" | "conflict" | "error" | null
  >(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadStatus, setUploadStatus] = useState<
    | "uploaded"
    | "conflict"
    | "invalid"
    | "unknown"
    | "pending"
    | "review"
    | "retryable"
    | null
  >(null);
  const [uploadId, setUploadId] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const [copySource, setCopySource] = useState("");
  const destinations =
    items?.flatMap((item) =>
      item.movable ? [item.name, ...(item.children ?? [])] : [],
    ) ?? [];
  const [moveFolder, setMoveFolder] = useState("moved");
  const [inMoveFolder, setInMoveFolder] = useState(false);
  const [copyTarget, setCopyTarget] = useState("");
  const [copyStatus, setCopyStatus] = useState<"verified" | "unknown" | null>(
    null,
  );
  const [archive, setArchive] = useState<File | null>(null);
  const [archiveStatus, setArchiveStatus] = useState<
    | {
        kind:
          | "invalid"
          | "unknown"
          | "rejected"
          | "retryable"
          | "pending"
          | "review"
          | "none";
        operationId?: string;
      }
    | { kind: "done"; directory: string }
    | null
  >(null);
  const [zipNames, setZipNames] = useState<string[]>([]);
  const archiveInput = useRef<HTMLInputElement>(null);
  async function checkArchive() {
    setBusy(true);
    try {
      const response = await fetch(
        `/api/v1/servers/${encodeURIComponent(id)}/files/reconcile-zip-fixture`,
        {
          method: "POST",
          headers: { "x-relay-request": "1" },
          signal: AbortSignal.timeout(30000),
        },
      );
      if (!response.ok) throw new Error();
      const result = await response.json();
      setArchiveStatus(
        result.status === "succeeded"
          ? { kind: "done", directory: result.directory }
          : {
              operationId: result.operationId,
              kind:
                result.status === "retryable"
                  ? "retryable"
                  : result.status === "needs_review"
                    ? "review"
                    : result.status === "pending"
                      ? "pending"
                      : result.status === "none"
                        ? "none"
                        : "unknown",
            },
      );
    } catch {
      setArchiveStatus({ kind: "unknown" });
    } finally {
      setBusy(false);
    }
  }
  async function extractArchive() {
    if (
      !archive ||
      busy ||
      archiveStatus?.kind === "pending" ||
      archiveStatus?.kind === "review"
    )
      return;
    setArchiveStatus(null);
    const zip = archive.name.endsWith(".zip");
    if (
      (!zip && !archive.name.endsWith(".gz")) ||
      archive.size > (zip ? 4227072 : 16512) ||
      archive.size === 0
    ) {
      setArchiveStatus({ kind: "invalid" });
      return;
    }
    setBusy(true);
    try {
      const bytes = zip ? null : new Uint8Array(await archive.arrayBuffer());
      const reply = await fetch(
        `/api/v1/servers/${encodeURIComponent(id)}/files/${zip ? "unzip-stream" : "gunzip"}-fixture`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": zip
              ? "application/octet-stream"
              : "application/json",
            "x-relay-request": "1",
          },
          body: bytes
            ? JSON.stringify({
                content: btoa(String.fromCharCode(...bytes)),
              })
            : archive,
          signal: AbortSignal.timeout(90000),
        },
      );
      if (reply.status === 400 || reply.status === 413) {
        setArchiveStatus({ kind: "invalid" });
        return;
      }
      if (
        reply.status === 409 &&
        (await reply.json()).error === "server_not_offline"
      ) {
        setArchiveStatus({ kind: "rejected" });
        return;
      }
      if (zip && reply.status === 202) {
        const pending = await reply.json();
        if (pending.status !== "pending")
          throw new Error("Extraction unverified");
        setArchiveStatus({ kind: "pending" });
        return;
      }
      if (reply.status !== 201) throw new Error("Extraction unverified");
      const result = (await reply.json()) as {
        directory: string;
        name: string;
        size: number;
        count: number;
      };
      if (
        !/^\/fixture-docs\/extract-[0-9a-f]{32}$/.test(result.directory) ||
        (zip
          ? !Number.isInteger(result.count) ||
            result.count < 1 ||
            result.count > 4
          : result.name !== "extracted.txt" ||
            !Number.isSafeInteger(result.size) ||
            result.size < 0 ||
            result.size > 16384)
      )
        throw new Error("Extraction unverified");
      const name = result.directory.slice("/fixture-docs/".length);
      setItems(
        (current) =>
          current &&
          [...current, { name, directory: true, size: 0 }].sort((a, b) =>
            a.name.localeCompare(b.name),
          ),
      );
      setArchiveStatus({ kind: "done", directory: result.directory });
      setArchive(null);
      if (archiveInput.current) archiveInput.current.value = "";
    } catch {
      setArchiveStatus({ kind: "unknown" });
    } finally {
      setBusy(false);
    }
  }
  async function copyFile(rename = false, moved = false, back = "", mode = "") {
    const folder = mode === "folder";
    const source = back || copySource,
      target = mode && !folder ? source : back || copyTarget;
    if (
      busy ||
      (folder
        ? !/^[a-z][a-z0-9_/-]{0,96}$/.test(target)
        : !source ||
          !/^[A-Za-z0-9_][A-Za-z0-9_. -]{0,79}$/.test(target) ||
          !/\.(txt|bin)$/.test(target))
    )
      return;
    setBusy(true);
    setCopyStatus(null);
    try {
      const reply = await fetch(
        `/api/v1/servers/${encodeURIComponent(id)}/files/${folder ? "create-folder" : mode ? "chmod" : rename ? "rename" : "copy"}-fixture`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "x-relay-request": "1",
          },
          body: JSON.stringify(
            folder
              ? { name: target }
              : mode
                ? { name: source, mode }
                : {
                    source,
                    target,
                    ...(moved || back
                      ? {
                          destination: moved ? moveFolder : "parent",
                          ...(back
                            ? { sourceFolder: path.slice(1).join("/") }
                            : {}),
                        }
                      : {}),
                  },
          ),
          signal: AbortSignal.timeout(30000),
        },
      );
      if (reply.status !== (!folder && (mode || rename) ? 200 : 201))
        throw new Error();
      const data = (await reply.json()) as {
        name?: string;
        size: number;
        mode?: string;
        movable?: boolean;
      };
      if (folder) {
        if (data.name !== target || !data.movable) throw new Error();
        const [parent, child] = target.split("/");
        setItems(
          (current) =>
            current &&
            (child
              ? current.map((item) =>
                  item.name === parent
                    ? { ...item, children: [...(item.children ?? []), target] }
                    : item,
                )
              : [
                  ...current,
                  { name: target, size: 0, directory: true, movable: true },
                ]),
        );
        setMoveFolder(target);
        setCopyTarget("");
        setCopyStatus("verified");
        return;
      }
      if (mode) {
        if (data.name !== source || data.mode !== mode) throw new Error();
        setCopyStatus("verified");
        return;
      }
      if (
        data.name !== target ||
        !Number.isSafeInteger(data.size) ||
        data.size < 0 ||
        data.size > 16384
      )
        throw new Error();
      setItems(
        (current) =>
          current &&
          [
            ...current.filter((item) => !rename || item.name !== source),
            ...(!moved && !back
              ? [{ name: target, size: data.size, directory: false }]
              : []),
          ].sort((a, b) => a.name.localeCompare(b.name)),
      );
      setCopyTarget("");
      if (rename) {
        setCopySource("");
        setPreview(null);
        setDraft(null);
      }
      setCopyStatus("verified");
    } catch {
      setCopyStatus("unknown");
    } finally {
      setBusy(false);
    }
  }
  function completeUpload(name: string, size: number) {
    setItems(
      (current) =>
        current &&
        [
          ...current.filter((item) => item.name !== name),
          { name, directory: false, size },
        ].sort((a, b) => a.name.localeCompare(b.name)),
    );
    setUploadFile(null);
    if (fileInput.current) fileInput.current.value = "";
    setUploadStatus("uploaded");
    setUploadId("");
  }
  async function checkUpload() {
    setBusy(true);
    try {
      const reply = await fetch(
        `/api/v1/servers/${encodeURIComponent(id)}/files/check-binary-fixture`,
        {
          method: "POST",
          headers: { "x-relay-request": "1" },
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!reply.ok) throw new Error();
      const result = await reply.json();
      if (result.status === "verified")
        completeUpload(result.name, result.size);
      else {
        setUploadId(result.operationId ?? "");
        setUploadStatus(
          (
            {
              pending: "pending",
              needs_review: "review",
              retryable: "retryable",
            } as const
          )[result.status as "pending" | "needs_review" | "retryable"] ?? null,
        );
      }
    } catch {
      setUploadStatus("unknown");
    } finally {
      setBusy(false);
    }
  }
  async function upload() {
    if (
      !uploadFile ||
      busy ||
      uploadStatus === "pending" ||
      uploadStatus === "review"
    )
      return;
    setUploadStatus(null);
    const large = uploadFile.name.endsWith(".bin") && uploadFile.size > 16384;
    if (
      !/^[A-Za-z0-9_][A-Za-z0-9_. -]{0,79}$/.test(uploadFile.name) ||
      !/\.(txt|bin)$/.test(uploadFile.name) ||
      uploadFile.size > (large ? 8388608 : 16384)
    ) {
      setUploadStatus("invalid");
      return;
    }
    setBusy(true);
    try {
      const bytes = large
        ? null
        : new Uint8Array(await uploadFile.arrayBuffer());
      const response = await fetch(
        `/api/v1/servers/${encodeURIComponent(id)}/files/${large ? `binary-stream-fixture?${new URLSearchParams({ name: uploadFile.name })}` : "upload-fixture"}`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": large
              ? "application/octet-stream"
              : "application/json",
            "x-relay-request": "1",
          },
          signal: AbortSignal.timeout(60000),
          body: bytes
            ? JSON.stringify({
                name: uploadFile.name,
                content: btoa(String.fromCharCode(...bytes)),
              })
            : uploadFile,
        },
      );
      if (response.status === 409) {
        setUploadStatus("conflict");
        return;
      }
      if (response.status === 400 || response.status === 413) {
        setUploadStatus("invalid");
        return;
      }
      if (response.status === 202) {
        const result = await response.json();
        setUploadId(result.operationId);
        setUploadStatus("pending");
        return;
      }
      if (response.status !== 201) throw new Error();
      const created = (await response.json()) as { name?: string };
      if (created.name !== uploadFile.name) throw new Error();
      completeUpload(uploadFile.name, uploadFile.size);
    } catch {
      setUploadStatus("unknown");
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (
      !preview ||
      draft === null ||
      busy ||
      new TextEncoder().encode(draft).length > 16384
    )
      return;
    setBusy(true);
    setSaveStatus(null);
    try {
      const response = await fetch(
        `/api/v1/servers/${encodeURIComponent(id)}/files/edit-fixture`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "x-relay-request": "1",
          },
          body: JSON.stringify({ version: preview.version, text: draft }),
          signal: AbortSignal.timeout(30000),
        },
      );
      const data = await response.json();
      if (response.status === 409 && data?.error === "file_version_conflict") {
        setSaveStatus("conflict");
        return;
      }
      if (
        !response.ok ||
        data?.name !== preview.name ||
        typeof data.text !== "string" ||
        typeof data.version !== "string"
      )
        throw new Error("Save unverified");
      setPreview(data);
      setDraft(null);
      setSaveStatus("saved");
    } catch {
      setSaveStatus("error");
    } finally {
      setBusy(false);
    }
  }
  async function openText(name: string) {
    setDraft(null);
    setSaveStatus(null);
    setDownloadError(false);
    setPreview(null);
    setPreviewError(false);
    setBusy(true);
    try {
      const query = new URLSearchParams({
        directory: `/${path.join("/")}`,
        preview: name,
      });
      const response = await fetch(
        `/api/v1/servers/${encodeURIComponent(id)}/files?${query}`,
        {
          cache: "no-store",
          credentials: "same-origin",
          signal: AbortSignal.timeout(30000),
        },
      );
      if (!response.ok) throw new Error("Preview unavailable");
      const data = await response.json();
      if (
        data?.name !== name ||
        typeof data.text !== "string" ||
        data.text.length > 16384 ||
        typeof data.version !== "string" ||
        !/^[a-f0-9]{64}$/.test(data.version)
      )
        throw new Error("Invalid preview");
      setPreview(data);
    } catch {
      setPreviewError(true);
    } finally {
      setBusy(false);
    }
  }
  const [downloadError, setDownloadError] = useState(false);
  const pendingDownload = useRef<AbortController | null>(null);
  useEffect(() => () => pendingDownload.current?.abort(), []);
  async function downloadFile(name: string, gzip = false, large = false) {
    if (large) {
      const link = document.createElement("a");
      link.href = `/api/v1/servers/${encodeURIComponent(id)}/files/binary-stream-fixture?${new URLSearchParams({ name, directory: `/${path.join("/")}` })}`;
      link.download = name;
      link.click();
      return;
    }
    const controller = new AbortController();
    pendingDownload.current = controller;
    setBusy(true);
    setDownloadError(false);
    try {
      const query = new URLSearchParams({
        directory: `/${path.join("/")}`,
        preview: name,
        download: "1",
      });
      const response = await fetch(
        `/api/v1/servers/${encodeURIComponent(id)}/files${gzip ? `/gzip-fixture?${new URLSearchParams({ name })}` : `?${query}`}`,
        {
          cache: "no-store",
          credentials: "same-origin",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(30000),
          ]),
        },
      );
      if (
        !response.ok ||
        !response.headers.get("content-disposition")?.startsWith("attachment;")
      )
        throw new Error();
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      if (blob.size > (gzip ? 16512 : 16384)) throw new Error();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = gzip ? `${name}.gz` : name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (!controller.signal.aborted) setDownloadError(true);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      if (pendingDownload.current === controller)
        pendingDownload.current = null;
    }
  }
  async function load(parts: string[]) {
    setDraft(null);
    setSaveStatus(null);
    setDownloadError(false);
    setPreview(null);
    setPreviewError(false);
    setBusy(true);
    setItems(null);
    setError(false);
    setPath(parts);
    setCopyStatus(null);
    try {
      const query = new URLSearchParams({ directory: `/${parts.join("/")}` });
      const response = await fetch(
        `/api/v1/servers/${encodeURIComponent(id)}/files?${query}`,
        {
          cache: "no-store",
          credentials: "same-origin",
          signal: AbortSignal.timeout(30000),
        },
      );
      if (!response.ok) throw new Error("Invalid directory");
      const data = (await response.json()) as Entry[];
      if (
        !Array.isArray(data) ||
        data.length > 100 ||
        !data.every(
          (row) =>
            typeof row?.name === "string" &&
            typeof row.directory === "boolean" &&
            Number.isSafeInteger(row.size),
        )
      )
        throw new Error("Invalid directory");
      setItems(data);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-busy={busy}>
      <h3>{en ? "Staging server files" : "File server staging"}</h3>
      {path.length === 1 && path[0] === "fixture-docs" && (
        <div>
          <label>
            {en ? "File to upload" : "File untuk diunggah"}{" "}
            <input
              ref={fileInput}
              type="file"
              accept=".txt,.bin"
              disabled={busy}
              onChange={(event) => {
                setUploadFile(event.currentTarget.files?.[0] ?? null);
                if (uploadStatus !== "pending" && uploadStatus !== "review") {
                  setUploadStatus(null);
                  setUploadId("");
                }
              }}
            />
          </label>
          <p>
            {en
              ? "Offline only · .txt 16 KiB · .bin 8 MiB · no overwrite."
              : "Khusus offline · .txt 16 KiB · .bin 8 MiB · tanpa menimpa."}
          </p>
          <Button
            disabled={
              !uploadFile ||
              busy ||
              uploadStatus === "pending" ||
              uploadStatus === "review"
            }
            onClick={() => void upload()}
          >
            {en ? "Upload file" : "Unggah file"}
          </Button>{" "}
          <Button disabled={busy} onClick={() => void checkUpload()}>
            {en ? "Check upload" : "Periksa unggahan"}
          </Button>
          {uploadStatus && (
            <output>
              {
                {
                  uploaded: en ? "Upload verified." : "Unggahan terverifikasi.",
                  conflict: en
                    ? "File exists or server is online."
                    : "File sudah ada atau server online.",
                  invalid: en ? "Invalid file." : "File tidak valid.",
                  review: en
                    ? "Upload needs review."
                    : "Unggahan perlu diperiksa.",
                  retryable: en
                    ? "Safe to retry upload."
                    : "Unggahan aman dicoba ulang.",
                  pending: en
                    ? "Upload pending."
                    : "Unggahan belum terkonfirmasi.",
                  unknown: en
                    ? "Check before retrying."
                    : "Periksa sebelum mencoba lagi.",
                }[uploadStatus]
              }
              {uploadId && <small> · ID: {uploadId}</small>}
            </output>
          )}
        </div>
      )}
      {path.join("/") === "fixture-docs" && items && (
        <div>
          <label>
            {en ? "Source file" : "File sumber"}{" "}
            <select
              value={copySource}
              disabled={busy}
              onChange={(e) => {
                setCopySource(e.currentTarget.value);
                setCopyStatus(null);
              }}
            >
              <option value="">{en ? "Select file" : "Pilih file"}</option>
              {items
                .filter(
                  (item) =>
                    !item.directory &&
                    /\.(txt|bin)$/.test(item.name) &&
                    item.size <= 16384,
                )
                .map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name}
                  </option>
                ))}
            </select>
          </label>{" "}
          <label>
            {en ? "Name / path" : "Nama / jalur"}{" "}
            <input
              value={copyTarget}
              maxLength={80}
              disabled={busy}
              onChange={(e) => {
                setCopyTarget(e.currentTarget.value);
                setCopyStatus(null);
              }}
            />
          </label>{" "}
          <Button
            disabled={
              busy ||
              !copySource ||
              copySource === copyTarget ||
              !/^[A-Za-z0-9_][A-Za-z0-9_. -]{0,79}$/.test(copyTarget) ||
              !/\.(txt|bin)$/.test(copyTarget)
            }
            onClick={() => void copyFile()}
          >
            {en ? "Copy file" : "Salin file"}
          </Button>
          <Button
            disabled={
              busy ||
              !copySource ||
              copySource === copyTarget ||
              !/^[A-Za-z0-9_][A-Za-z0-9_. -]{0,79}$/.test(copyTarget) ||
              !/\.(txt|bin)$/.test(copyTarget)
            }
            onClick={() => void copyFile(true)}
          >
            {en ? "Rename file" : "Ubah nama file"}
          </Button>
          <label>
            {en ? "Destination folder" : "Folder tujuan"}{" "}
            <select
              value={moveFolder}
              onChange={(event) => setMoveFolder(event.currentTarget.value)}
              disabled={busy}
            >
              {destinations.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>{" "}
          <Button
            disabled={
              busy ||
              !copySource ||
              !copyTarget ||
              !destinations.includes(moveFolder)
            }
            onClick={() => void copyFile(true, true)}
          >
            {en ? "Move file" : "Pindahkan file"}
          </Button>
          <Button
            disabled={busy || !copyTarget}
            onClick={() => void copyFile(false, false, "", "folder")}
          >
            {en ? "Create folder" : "Buat folder"}
          </Button>
          <span>
            chmod{" "}
            {["600", "644"].map((mode) => (
              <Button
                key={mode}
                disabled={busy || !copySource.endsWith(".txt")}
                onClick={() => void copyFile(false, false, "", mode)}
              >
                {mode}
              </Button>
            ))}
          </span>
        </div>
      )}
      {path.join("/") === "fixture-docs" && items && (
        <FileBatch
          id={id}
          en={en}
          busy={busy}
          onBusy={setBusy}
          destinations={destinations}
          files={items
            .filter(
              (item) =>
                !item.directory &&
                /\.(txt|bin)$/.test(item.name) &&
                item.size <= 1048576,
            )
            .map((item) => item.name)}
          onComplete={(operation, results) => {
            setItems((current) => {
              if (!current) return current;
              const done = results.filter((item) => item.status === "verified");
              if (operation === "move")
                return current.filter(
                  (item) => !done.some((result) => result.source === item.name),
                );
              return [
                ...current,
                ...done.map((result) => ({
                  name: result.target,
                  directory: false,
                  size:
                    current.find((item) => item.name === result.source)?.size ??
                    0,
                })),
              ].sort((a, b) => a.name.localeCompare(b.name));
            });
          }}
        />
      )}
      {path.join("/") === "fixture-docs" && items && (
        <div>
          <p>
            {en
              ? "Gzip (1), ZIP (4), 16 KiB each."
              : "Gzip (1), ZIP (4), 16 KiB per file."}
          </p>
          <Button
            disabled={busy || !copySource.endsWith(".txt")}
            onClick={() => void downloadFile(copySource, true)}
          >
            {en ? "Download as gzip" : "Unduh sebagai gzip"}
          </Button>{" "}
          <label>
            {en ? "ZIP source files" : "File sumber ZIP"}{" "}
            <select
              multiple
              size={3}
              value={zipNames}
              disabled={busy}
              onChange={(event) =>
                setZipNames(
                  Array.from(
                    event.currentTarget.selectedOptions,
                    (option) => option.value,
                  ),
                )
              }
            >
              {items
                .filter(
                  (item) =>
                    !item.directory &&
                    item.size <=
                      (item.name.endsWith(".bin") ? 1048576 : 16384) &&
                    /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}\.(txt|bin)$/.test(
                      item.name,
                    ),
                )
                .map((item) => (
                  <option key={item.name}>{item.name}</option>
                ))}
            </select>
          </label>{" "}
          {zipNames.length > 0 && zipNames.length <= 4 && (
            <a
              href={`/api/v1/servers/${encodeURIComponent(id)}/files/zip-fixture?${new URLSearchParams({ names: zipNames.join(",") })}`}
              download
            >
              {en ? "Download ZIP" : "Unduh ZIP"}
            </a>
          )}{" "}
          <label>
            {en ? "Archive to extract" : "Arsip untuk diekstrak"}{" "}
            <input
              ref={archiveInput}
              type="file"
              accept=".gz,.zip,application/gzip,application/zip"
              disabled={busy}
              onChange={(event) => {
                setArchive(event.currentTarget.files?.[0] ?? null);
                if (
                  archiveStatus?.kind !== "pending" &&
                  archiveStatus?.kind !== "review"
                )
                  setArchiveStatus(null);
              }}
            />
          </label>{" "}
          <Button
            disabled={
              busy ||
              !archive ||
              archiveStatus?.kind === "pending" ||
              archiveStatus?.kind === "review"
            }
            onClick={() => void extractArchive()}
          >
            {en ? "Extract to new folder" : "Ekstrak ke folder baru"}
          </Button>
          <Button disabled={busy} onClick={() => void checkArchive()}>
            {en ? "Check ZIP extraction" : "Periksa hasil ekstraksi ZIP"}
          </Button>
          {archiveStatus && (
            <output>
              {archiveStatus.kind === "done"
                ? en
                  ? `Extracted and verified: ${archiveStatus.directory}`
                  : `Ekstraksi terverifikasi: ${archiveStatus.directory}`
                : archiveStatus.kind === "retryable"
                  ? en
                    ? "Safe to retry."
                    : "Aman dicoba ulang."
                  : archiveStatus.kind === "review"
                    ? en
                      ? "Needs manual review. Do not retry."
                      : "Perlu pemeriksaan manual. Jangan coba ulang."
                    : archiveStatus.kind === "pending"
                      ? en
                        ? "Check again later."
                        : "Periksa lagi nanti."
                      : archiveStatus.kind === "none"
                        ? en
                          ? "No ZIP operation."
                          : "Belum ada operasi ZIP."
                        : archiveStatus.kind === "invalid"
                          ? en
                            ? "Invalid text archive."
                            : "Arsip teks tidak valid."
                          : archiveStatus.kind === "rejected"
                            ? en
                              ? "Extraction requires an offline server."
                              : "Ekstraksi membutuhkan server offline."
                            : en
                              ? "Check before retrying."
                              : "Periksa sebelum mencoba lagi."}
              {archiveStatus.kind === "review" && archiveStatus.operationId && (
                <small> · ID: {archiveStatus.operationId}</small>
              )}
            </output>
          )}
        </div>
      )}
      <Button onClick={() => void load([])} disabled={busy}>
        {en ? "Open file list" : "Buka daftar file"}
      </Button>
      {!!path.length && (
        <Button onClick={() => void load(path.slice(0, -1))} disabled={busy}>
          {en ? "Parent folder" : "Folder induk"}
        </Button>
      )}
      {(items || error || busy) && (
        <p>
          <code>/{path.join("/")}</code>
        </p>
      )}
      {error && (
        <p role="alert">
          {en ? "Folder unavailable." : "Folder tidak tersedia."}
        </p>
      )}
      {items?.length === 0 && (
        <output>{en ? "Empty folder." : "Folder kosong."}</output>
      )}
      {!!items?.length && (
        <ul aria-label={en ? "Folder entries" : "Isi folder"}>
          {items.map((item) => (
            <li key={item.name}>
              {item.directory && path.length < 4 ? (
                <Button
                  disabled={busy}
                  onClick={() => {
                    setInMoveFolder(!!item.movable);
                    void load([...path, item.name]);
                  }}
                >
                  {item.name}
                </Button>
              ) : !item.directory &&
                item.name.endsWith(".txt") &&
                item.size <= 16384 ? (
                <Button
                  disabled={busy}
                  onClick={() => void openText(item.name)}
                >
                  {item.name}
                </Button>
              ) : (
                <span>
                  {item.name}
                  {item.directory ? "/" : ` · ${item.size} B`}
                </span>
              )}
              {!item.directory &&
                /\.(txt|bin)$/.test(item.name) &&
                item.size <= (item.name.endsWith(".bin") ? 8388608 : 16384) && (
                  <Button
                    disabled={busy}
                    aria-label={`${en ? "Download" : "Unduh"} ${item.name}`}
                    onClick={() =>
                      void downloadFile(item.name, false, item.size > 16384)
                    }
                  >
                    {en ? "Download" : "Unduh"}
                  </Button>
                )}
              {inMoveFolder &&
                path.length > 1 &&
                !item.directory &&
                item.name.endsWith(".bin") && (
                  <Button
                    disabled={busy}
                    onClick={() => void copyFile(true, false, item.name)}
                  >
                    {en ? "Move back" : "Pindahkan kembali"}
                  </Button>
                )}
            </li>
          ))}
        </ul>
      )}
      {copyStatus && (
        <output>
          {copyStatus === "verified"
            ? en
              ? "Operation verified."
              : "Operasi terverifikasi."
            : en
              ? "Operation not confirmed."
              : "Operasi belum terkonfirmasi."}
        </output>
      )}
      {downloadError && (
        <p role="alert">
          {en ? "Download unavailable." : "Unduhan tidak tersedia."}
        </p>
      )}
      {previewError && (
        <p role="alert">
          {en ? "Preview unavailable." : "Pratinjau tidak tersedia."}
        </p>
      )}
      {preview && (
        <section aria-label={en ? "Text preview" : "Pratinjau teks"}>
          <h4>{preview.name}</h4>
          <Button
            disabled={busy}
            onClick={() => void downloadFile(preview.name)}
          >
            {en ? "Download" : "Unduh"}
          </Button>
          {path.length > 1 && inMoveFolder && (
            <Button
              disabled={busy}
              onClick={() => void copyFile(true, false, preview.name)}
            >
              {en
                ? "Move back to fixture-docs"
                : "Pindahkan kembali ke fixture-docs"}
            </Button>
          )}
          {path.join("/") === "fixture-docs" &&
            preview.name === "example.txt" &&
            (draft === null ? (
              <Button
                disabled={busy}
                onClick={() => {
                  setSaveStatus(null);
                  setDraft(preview.text);
                }}
              >
                {en ? "Edit staging text" : "Edit teks staging"}
              </Button>
            ) : (
              <>
                <p>
                  {en ? "The server must be offline." : "Server harus offline."}
                </p>
                <textarea
                  aria-label={en ? "Text editor" : "Editor teks"}
                  value={draft}
                  onChange={(event) => setDraft(event.currentTarget.value)}
                  maxLength={16384}
                  rows={6}
                  disabled={busy}
                />
                <Button
                  disabled={
                    busy ||
                    saveStatus !== null ||
                    new TextEncoder().encode(draft).length > 16384
                  }
                  onClick={() => void save()}
                >
                  {en ? "Save text" : "Simpan teks"}
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => void openText(preview.name)}
                >
                  {en ? "Reload file" : "Muat ulang file"}
                </Button>
              </>
            ))}
          {saveStatus === "saved" && (
            <output>
              {en ? "Saved and verified." : "Tersimpan dan terverifikasi."}
            </output>
          )}
          {saveStatus === "conflict" && (
            <p role="alert">
              {en
                ? "File changed. Reload before saving."
                : "File sudah berubah. Muat ulang sebelum menyimpan."}
            </p>
          )}
          {saveStatus === "error" && (
            <p role="alert">
              {en
                ? "Save not verified. Check the server and reload the file."
                : "Penyimpanan belum terverifikasi. Periksa server dan muat ulang file."}
            </p>
          )}
          <pre>{preview.text}</pre>
        </section>
      )}
    </section>
  );
}
