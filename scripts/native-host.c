#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_MESSAGE_BYTES (1024 * 1024)
#define PIPE_NAME "\\\\.\\pipe\\jarvis-web-agent"
#define APP_PIPE_RETRY_MS 250
#define APP_PIPE_RETRY_COUNT 40

static HANDLE app_pipe;
static HANDLE native_output;
static int native_input_fd;

static BOOL write_all(HANDLE handle, const void *buffer, DWORD length) {
  const BYTE *bytes = (const BYTE *)buffer;
  while (length > 0) {
    DWORD written = 0;
    if (!WriteFile(handle, bytes, length, &written, NULL) || written == 0) return FALSE;
    bytes += written;
    length -= written;
  }
  return TRUE;
}

static BOOL app_pipe_io(void *buffer, DWORD length, DWORD *transferred, BOOL write) {
  OVERLAPPED overlapped = {0};
  overlapped.hEvent = CreateEventA(NULL, TRUE, FALSE, NULL);
  if (overlapped.hEvent == NULL) return FALSE;

  const BOOL completed =
      write ? WriteFile(app_pipe, buffer, length, transferred, &overlapped)
            : ReadFile(app_pipe, buffer, length, transferred, &overlapped);
  BOOL success = completed;
  if (!completed) {
    const DWORD error = GetLastError();
    if (error == ERROR_IO_PENDING) {
      success = WaitForSingleObject(overlapped.hEvent, INFINITE) == WAIT_OBJECT_0 &&
                GetOverlappedResult(app_pipe, &overlapped, transferred, FALSE);
    } else {
      SetLastError(error);
    }
  }
  CloseHandle(overlapped.hEvent);
  return success;
}

static BOOL write_app_all(const void *buffer, DWORD length) {
  const BYTE *bytes = (const BYTE *)buffer;
  while (length > 0) {
    DWORD written = 0;
    if (!app_pipe_io((void *)bytes, length, &written, TRUE) || written == 0) return FALSE;
    bytes += written;
    length -= written;
  }
  return TRUE;
}

static BOOL read_exact(void *buffer, DWORD length) {
  BYTE *bytes = (BYTE *)buffer;
  while (length > 0) {
    const int read = _read(native_input_fd, bytes, length);
    if (read <= 0) return FALSE;
    bytes += (DWORD)read;
    length -= (DWORD)read;
  }
  return TRUE;
}

static BOOL read_app(void *buffer, DWORD length, DWORD *read) {
  return app_pipe_io(buffer, length, read, FALSE);
}

static BOOL send_native_message(const char *message, DWORD length) {
  if (length > MAX_MESSAGE_BYTES) return FALSE;
  return write_all(native_output, &length, sizeof(length)) &&
         write_all(native_output, message, length);
}

static BOOL extract_message(const char *line, char *message, DWORD capacity, DWORD *length) {
  const char *start = strstr(line, "\"message\"");
  if (start == NULL) return FALSE;
  start = strchr(start, ':');
  if (start == NULL) return FALSE;
  start++;
  while (*start == ' ' || *start == '\t') start++;
  if (*start != '{' && *start != '[') return FALSE;

  char closers[128];
  DWORD depth = 0;
  BOOL in_string = FALSE;
  BOOL escaped = FALSE;
  const char *end = start;
  for (; *end; end++) {
    const char c = *end;
    if (in_string) {
      if (escaped) escaped = FALSE;
      else if (c == '\\') escaped = TRUE;
      else if (c == '"') in_string = FALSE;
      continue;
    }
    if (c == '"') {
      in_string = TRUE;
      continue;
    }
    if (c == '{' || c == '[') {
      if (depth >= sizeof(closers)) return FALSE;
      closers[depth++] = c == '{' ? '}' : ']';
    } else if (c == '}' || c == ']') {
      if (depth == 0 || closers[depth - 1] != c) return FALSE;
      if (--depth == 0) {
        end++;
        break;
      }
    }
  }
  if (depth != 0) return FALSE;
  const size_t size = (size_t)(end - start);
  if (size == 0 || size > capacity || size > MAX_MESSAGE_BYTES) return FALSE;
  memcpy(message, start, size);
  *length = (DWORD)size;
  return TRUE;
}

static DWORD WINAPI read_app_messages(LPVOID unused) {
  (void)unused;
  char *line = (char *)malloc(MAX_MESSAGE_BYTES + 1024);
  char *message = (char *)malloc(MAX_MESSAGE_BYTES);
  if (line == NULL || message == NULL) {
    fprintf(stderr, "Jarvis native host: out of memory.\n");
    free(line);
    free(message);
    return 1;
  }

  DWORD used = 0;
  char chunk[4096];
  for (;;) {
    DWORD read = 0;
    if (!read_app(chunk, sizeof(chunk), &read) || read == 0) break;
    for (DWORD i = 0; i < read; i++) {
      if (chunk[i] != '\n') {
        if (used >= MAX_MESSAGE_BYTES + 1023) {
          fprintf(stderr, "Jarvis native host: desktop message exceeded the limit.\n");
          free(line);
          free(message);
          return 1;
        }
        line[used++] = chunk[i];
        continue;
      }
      line[used] = '\0';
      DWORD message_length = 0;
      if (!extract_message(line, message, MAX_MESSAGE_BYTES, &message_length) ||
          !send_native_message(message, message_length)) {
        fprintf(stderr, "Jarvis native host: could not forward a desktop message.\n");
        free(line);
        free(message);
        return 1;
      }
      used = 0;
    }
  }
  free(line);
  free(message);
  return 0;
}

int main(void) {
  native_output = GetStdHandle(STD_OUTPUT_HANDLE);
  native_input_fd = _fileno(stdin);
  if (native_input_fd == -1 || _setmode(native_input_fd, _O_BINARY) == -1) {
    fprintf(stderr, "Jarvis native host could not read its Native Messaging input.\n");
    return 1;
  }
  for (int attempt = 0; attempt < APP_PIPE_RETRY_COUNT; attempt++) {
    app_pipe = CreateFileA(
        PIPE_NAME, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, FILE_FLAG_OVERLAPPED, NULL);
    if (app_pipe != INVALID_HANDLE_VALUE) break;
    if (attempt + 1 < APP_PIPE_RETRY_COUNT) Sleep(APP_PIPE_RETRY_MS);
  }
  if (app_pipe == INVALID_HANDLE_VALUE) {
    fprintf(stderr, "Jarvis native host could not connect to the running desktop app.\n");
    return 1;
  }

  static const char connected[] = "{\"type\":\"host-connected\"}\n";
  if (!write_app_all(connected, (DWORD)(sizeof(connected) - 1))) {
    fprintf(stderr, "Jarvis native host could not initialize its desktop connection.\n");
    CloseHandle(app_pipe);
    return 1;
  }

  HANDLE reader = CreateThread(NULL, 0, read_app_messages, NULL, 0, NULL);
  if (reader == NULL) {
    fprintf(stderr, "Jarvis native host could not start its message reader.\n");
    CloseHandle(app_pipe);
    return 1;
  }

  for (;;) {
    DWORD length = 0;
    if (!read_exact(&length, sizeof(length))) break;
    if (length == 0 || length > MAX_MESSAGE_BYTES) {
      fprintf(stderr, "Jarvis native host received an invalid message size.\n");
      CancelIoEx(app_pipe, NULL);
      WaitForSingleObject(reader, INFINITE);
      CloseHandle(reader);
      CloseHandle(app_pipe);
      return 1;
    }
    char *body = (char *)malloc(length);
    if (body == NULL || !read_exact(body, length)) {
      free(body);
      break;
    }

    static const char prefix[] = "{\"type\":\"extension-message\",\"message\":";
    static const char suffix[] = "}\n";
    const DWORD envelope_length = (DWORD)(sizeof(prefix) - 1) + length + (DWORD)(sizeof(suffix) - 1);
    char *envelope = (char *)malloc(envelope_length);
    if (envelope == NULL) {
      free(body);
      fprintf(stderr, "Jarvis native host: out of memory.\n");
      break;
    }
    memcpy(envelope, prefix, sizeof(prefix) - 1);
    memcpy(envelope + sizeof(prefix) - 1, body, length);
    memcpy(envelope + sizeof(prefix) - 1 + length, suffix, sizeof(suffix) - 1);
    free(body);
    const BOOL sent = write_app_all(envelope, envelope_length);
    free(envelope);
    if (!sent) break;
  }

  CancelIoEx(app_pipe, NULL);
  WaitForSingleObject(reader, INFINITE);
  CloseHandle(reader);
  CloseHandle(app_pipe);
  return 0;
}
