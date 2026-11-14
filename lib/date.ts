import {
  differenceInMinutes,
  format,
  isAfter,
  isBefore,
  isValid,
  parse,
  parseISO,
} from "date-fns";
import {
  Timestamp,
  serverTimestamp as createServerTimestamp,
  type FieldValue,
} from "firebase/firestore";

export type DateInput = Date | number | string | Timestamp;

export function nowDate(): Date {
  return new Date();
}

export function nowMillis(): number {
  return nowDate().getTime();
}

export function dateFromMillis(milliseconds: number): Date {
  return new Date(milliseconds);
}

export function toDate(value: DateInput): Date {
  if (value instanceof Timestamp) return value.toDate();
  if (value instanceof Date) return value;
  return typeof value === "number" ? dateFromMillis(value) : new Date(value);
}

export function toMillis(value: DateInput): number {
  return toDate(value).getTime();
}

export function parseDateTime(value: string): Date | null {
  const parsed = parseISO(value);
  return isValid(parsed) ? parsed : null;
}

export function addDays(value: DateInput, amount: number): Date {
  const date = toDate(value);
  date.setDate(date.getDate() + amount);
  return date;
}

export function setTimeOfDay(
  value: DateInput,
  hour: number,
  minute: number,
  second = 0,
  millisecond = 0,
): Date {
  const date = toDate(value);
  date.setHours(hour, minute, second, millisecond);
  return date;
}

export function dayOfWeek(value: DateInput): number {
  return toDate(value).getDay();
}

export function dayOfMonth(value: DateInput): number {
  return toDate(value).getDate();
}

export function hourOfDay(value: DateInput): number {
  return toDate(value).getHours();
}

export function minuteOfHour(value: DateInput): number {
  return toDate(value).getMinutes();
}

export function toISOString(value: DateInput): string {
  return toDate(value).toISOString();
}

export function toFirestoreTimestamp(value: DateInput): Timestamp {
  return Timestamp.fromDate(toDate(value));
}

export function firestoreServerTimestamp(): FieldValue {
  return createServerTimestamp();
}

export function formatDateTime(
  value: DateInput,
  fmt: string = "PPpp",
): string {
  const date = toDate(value);
  return isValid(date) ? format(date, fmt) : "--";
}

export function formatTime(
  value: DateInput,
  fmt: string = "hh:mm a",
): string {
  return formatDateTime(value, fmt);
}

/**
 * Converts "HH:mm" string into Date (today)
 */
export function parseShiftTime(time: string): Date | null {
  const parsed = parse(time, "HH:mm", nowDate());
  return isValid(parsed) ? parsed : null;
}

/**
 * Format shift time safely
 */
export function formatShiftTime(time: string): string {
  const date = parseShiftTime(time);
  return date ? format(date, "hh:mm a") : "--:--";
}

/**
 * Check if current time is late (clock-in)
 */
export function isLateFromShift(startTime: string, now: Date = nowDate()) {
  const start = parseShiftTime(startTime);
  if (!start) return false;

  return isAfter(now, start);
}

/**
 * Check if current time is early leave (clock-out)
 */
export function isEarlyLeaveFromShift(endTime: string, now: Date = nowDate()) {
  const end = parseShiftTime(endTime);
  if (!end) return false;

  return isBefore(now, end);
}

// ---------- timestamp helpers ------------------------------------------------

/**
 * Format a Firestore Timestamp into a string (default 12‑hour time)
 */
export function formatTimestamp(
  ts?: DateInput | null,
  fmt: string = "hh:mm a",
): string {
  if (!ts) return "--:--";
  return formatDateTime(ts, fmt);
}

/**
 * Format a Firestore Timestamp into a date string (default long date)
 */
export function formatDate(
  ts?: DateInput | null,
  fmt: string = "dd MMMM yyyy",
): string {
  if (!ts) return "--";
  return formatDateTime(ts, fmt);
}

/**
 * Compute duration between two timestamps and return as "HH:mm:ss hrs".
 */
export function durationBetween(
  start?: Timestamp | null,
  end?: Timestamp | null,
): string {
  if (!start || !end) return "--:--:-- hrs";
  const minutes = differenceInMinutes(end.toDate(), start.toDate());
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${String(hours).padStart(2, "0")}:
    ${String(mins).padStart(2, "0")}:
    00 hrs`.replace(/\s+/g, " ");
}