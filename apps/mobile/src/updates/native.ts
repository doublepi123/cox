import { registerPlugin } from "@capacitor/core";

export type InstalledClientChannel = "android" | "testflight" | "sideload" | "unknown";

export interface InstalledClient {
  readonly channel: InstalledClientChannel;
  readonly version: string;
  readonly build: string;
}

interface NativeUpdates {
  openPrivacyPolicy(): Promise<void>;
  getInstalledClient(): Promise<InstalledClient>;
  fetchClientManifest(): Promise<{ readonly manifest: unknown }>;
  openClientRelease(options: {
    readonly channel: InstalledClientChannel;
    readonly version: string;
  }): Promise<void>;
}

const nativeUpdates = registerPlugin<NativeUpdates>("CoxLauncherUpdates");

export const privacyPolicyUrl = "https://doublepi.dev/cox/privacy/";

export function openPrivacyPolicy(): Promise<void> {
  return nativeUpdates.openPrivacyPolicy();
}

export function getInstalledClient(): Promise<InstalledClient> {
  return nativeUpdates.getInstalledClient();
}

export async function fetchClientManifest(): Promise<unknown> {
  return (await nativeUpdates.fetchClientManifest()).manifest;
}

export function openClientRelease(channel: InstalledClientChannel, version: string): Promise<void> {
  return nativeUpdates.openClientRelease({ channel, version });
}
