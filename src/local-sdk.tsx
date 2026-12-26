/* Local replacements for the three hosted-runtime helpers the UI uses.
   In the Muse build these come from @hatch/space-sdk/client; here they
   are plain browser implementations so Birdy runs anywhere. */

export function SafeAreaTopScrim(_props: { backgroundColor?: string }) {
  return null;
}

export async function fileToBase64(
  file: Blob,
): Promise<{ dataBase64: string; mimeType: string }> {
  const buffer = await file.arrayBuffer();
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return { dataBase64: btoa(binary), mimeType: file.type || "application/octet-stream" };
}

export function useSpaceViewer(): {
  you: { name: string; role: string };
  host: { name: string };
} {
  return { you: { name: "Demo User", role: "owner" }, host: { name: "Demo User" } };
}
