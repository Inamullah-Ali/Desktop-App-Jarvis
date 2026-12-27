#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_MESSAGE_BYTES (1024 * 1024)
#define HOST_NAME "com.jarvis.web_agent"
#define APP_CONNECT_RETRY_MS 250
#define APP_CONNECT_RETRY_COUNT 40
#define AUTH_TOKEN_LENGTH 64

static SOCKET app_socket = INVALID_SOCKET;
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

static BOOL write_app_all(const void *buffer, DWORD length) {
  const BYTE *bytes = (const BYTE *)buffer;
  while (length > 0) {
    const int written = send(app_socket, (const char *)bytes, (int)length, 0);
    if (written <= 0) return FALSE;
    bytes += (DWORD)written;
    length -= (DWORD)written;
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
  const int received = recv(app_socket, (char *)buffer, (int)length, 0);
  if (received <= 0) return FALSE;
  *read = (DWORD)received;
  return TRUE;
}

static BOOL read_connection_settings(DWORD *port, char *token, DWORD token_capacity) {
  static const char *registry_paths[] = {
      "Software\\Google\\Chrome\\NativeMessagingHosts\\" HOST_NAME,
      "Software\\Microsoft\\Edge\\NativeMessagingHosts\\" HOST_NAME};
  for (size_t i = 0; i < sizeof(registry_paths) / sizeof(registry_paths[0]); i++) {
    HKEY key;
    if (RegOpenKeyExA(HKEY_CURRENT_USER, registry_paths[i], 0, KEY_QUERY_VALUE, &key) !=
        ERROR_SUCCESS) {
      continue;
    }

    DWORD type = 0;
    DWORD port_size = sizeof(*port);
    const LONG port_result =
        RegQueryValueExA(key, "JarvisPort", NULL, &type, (BYTE *)port, &port_size);
    if (port_result != ERROR_SUCCESS || type != REG_DWORD || *port == 0 || *port > 65535) {
      RegCloseKey(key);
      continue;
    }

    DWORD token_size = token_capacity;
    type = 0;
    const LONG token_result =
        RegQueryValueExA(key, "JarvisToken", NULL, &type, (BYTE *)token, &token_size);
    RegCloseKey(key);
    if (token_result != ERROR_SUCCESS || type != REG_SZ ||
        token_size <= AUTH_TOKEN_LENGTH || token_size > token_capacity ||
        strlen(token) != AUTH_TOKEN_LENGTH) {
      continue;
    }

    BOOL valid_token = TRUE;
    for (DWORD j = 0; j < AUTH_TOKEN_LENGTH; j++) {
      const char c = token[j];
      if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) {
        valid_token = FALSE;
        break;
      }
    }
    if (valid_token) return TRUE;
  }
  return FALSE;
}

static BOOL connect_to_app(DWORD port, const char *token) {
  struct sockaddr_in address = {0};
  address.sin_family = AF_INET;
  address.sin_port = htons((u_short)port);
  if (InetPtonA(AF_INET, "127.0.0.1", &address.sin_addr) != 1) return FALSE;

  for (int attempt = 0; attempt < APP_CONNECT_RETRY_COUNT; attempt++) {
    app_socket = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (app_socket != INVALID_SOCKET &&
        connect(app_socket, (const struct sockaddr *)&address, sizeof(address)) == 0) {
      char authentication[128];
      const int length = sprintf_s(
          authentication, sizeof(authentication),
          "{\"type\":\"host-auth\",\"token\":\"%.*s\"}\n", AUTH_TOKEN_LENGTH, token);
      if (length > 0 && write_app_all(authentication, (DWORD)length)) return TRUE;
    }

    if (app_socket != INVALID_SOCKET) {
      closesocket(app_socket);
      app_socket = INVALID_SOCKET;
    }
    if (attempt + 1 < APP_CONNECT_RETRY_COUNT) Sleep(APP_CONNECT_RETRY_MS);
  }
  return FALSE;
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
  WSADATA winsock_data;
  if (WSAStartup(MAKEWORD(2, 2), &winsock_data) != 0) {
    fprintf(stderr, "Jarvis native host could not initialize Windows networking.\n");
    return 1;
  }
  DWORD port = 0;
  char token[128] = {0};
  if (!read_connection_settings(&port, token, sizeof(token))) {
    fprintf(stderr, "Jarvis native host could not read its local connection settings.\n");
    WSACleanup();
    return 1;
  }
  if (!connect_to_app(port, token)) {
    fprintf(stderr, "Jarvis native host could not connect to the running desktop app.\n");
    WSACleanup();
    return 1;
  }

  static const char connected[] = "{\"type\":\"host-connected\"}\n";
  if (!write_app_all(connected, (DWORD)(sizeof(connected) - 1))) {
    fprintf(stderr, "Jarvis native host could not initialize its desktop connection.\n");
    closesocket(app_socket);
    WSACleanup();
    return 1;
  }

  HANDLE reader = CreateThread(NULL, 0, read_app_messages, NULL, 0, NULL);
  if (reader == NULL) {
    fprintf(stderr, "Jarvis native host could not start its message reader.\n");
    closesocket(app_socket);
    WSACleanup();
    return 1;
  }

  for (;;) {
    DWORD length = 0;
    if (!read_exact(&length, sizeof(length))) break;
    if (length == 0 || length > MAX_MESSAGE_BYTES) {
      fprintf(stderr, "Jarvis native host received an invalid message size.\n");
      shutdown(app_socket, SD_BOTH);
      closesocket(app_socket);
      WaitForSingleObject(reader, INFINITE);
      CloseHandle(reader);
      WSACleanup();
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

  shutdown(app_socket, SD_BOTH);
  closesocket(app_socket);
  WaitForSingleObject(reader, INFINITE);
  CloseHandle(reader);
  WSACleanup();
  return 0;
}
