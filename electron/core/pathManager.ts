import { app } from 'electron'
import path from 'node:path'

export function getBinariesDirectory(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'bin')
    : path.join(process.cwd(), 'bin')
}

export function getSoxExecutablePath(): string {
  return path.join(getBinariesDirectory(), 'sox', 'sox.exe')
}

export function getFfmpegExecutablePath(): string {
  return path.join(getBinariesDirectory(), 'ffmpeg.exe')
}

export function getDenoExecutablePath(): string {
  return path.join(getBinariesDirectory(), 'deno.exe')
}

export function getYtDlpExecutablePath(): string {
  return path.join(getBinariesDirectory(), 'yt-dlp.exe')
}
