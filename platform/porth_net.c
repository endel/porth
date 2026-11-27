// non-blocking TCP for the runtime's fetch and WebSocket
#include "porth.h"
#include <string.h>
#include <stdio.h>

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
typedef SOCKET sock_t;
#define BAD_SOCKET INVALID_SOCKET
#define close_socket closesocket
static int would_block(void) { const int e = WSAGetLastError(); return e == WSAEWOULDBLOCK || e == WSAEINPROGRESS || e == WSAENOTCONN; }
static void set_nonblocking(sock_t s) { u_long on = 1; ioctlsocket(s, FIONBIO, &on); }
static void net_init(void) { static int done; if (!done) { WSADATA data; WSAStartup(MAKEWORD(2, 2), &data); done = 1; } }
#else
#include <sys/types.h>
#include <sys/socket.h>
#include <sys/select.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <netdb.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <signal.h>
typedef int sock_t;
#define BAD_SOCKET (-1)
#define close_socket close
static int would_block(void) { return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINPROGRESS || errno == ENOTCONN || errno == EINTR; }
static void set_nonblocking(sock_t s) { fcntl(s, F_SETFL, fcntl(s, F_GETFL, 0) | O_NONBLOCK); }
// a write to a closed peer reports an error, it does not end the program
static void net_init(void) { static int done; if (!done) { signal(SIGPIPE, SIG_IGN); done = 1; } }
#endif

#define MAX_SOCKETS 64
static struct { sock_t socket; int state; int used; } sockets[MAX_SOCKETS];

int porth_tcp_connect(const char *host, int port) {
  net_init();
  int handle = -1;
  for (int i = 0; i < MAX_SOCKETS; i++) if (!sockets[i].used) { handle = i; break; }
  if (handle < 0) return -1;

  char service[16];
  snprintf(service, sizeof(service), "%d", port);
  struct addrinfo hints, *found = NULL;
  memset(&hints, 0, sizeof(hints));
  hints.ai_socktype = SOCK_STREAM;
  if (getaddrinfo(host, service, &hints, &found) != 0 || !found) return -1;

  // the first address that starts connecting; localhost may be ::1 or 127.0.0.1, so a refusal moves on
  sock_t s = BAD_SOCKET;
  for (struct addrinfo *a = found; a; a = a->ai_next) {
    s = socket(a->ai_family, a->ai_socktype, a->ai_protocol);
    if (s == BAD_SOCKET) continue;
    // connect blocking: the page awaits it anyway, and a refusal is known at once on the next address
    if (connect(s, a->ai_addr, (int)a->ai_addrlen) == 0) break;
    close_socket(s);
    s = BAD_SOCKET;
  }
  freeaddrinfo(found);
  if (s == BAD_SOCKET) return -1;

  const int on = 1;
  setsockopt(s, IPPROTO_TCP, TCP_NODELAY, (const char *)&on, sizeof(on));
  set_nonblocking(s);
  sockets[handle].socket = s;
  sockets[handle].state = 1;
  sockets[handle].used = 1;
  return handle;
}

static int valid(int handle) { return handle >= 0 && handle < MAX_SOCKETS && sockets[handle].used; }

int porth_tcp_state(int handle) { return valid(handle) ? sockets[handle].state : -1; }

long porth_tcp_send(int handle, const uint8_t *bytes, size_t size) {
  if (!valid(handle) || sockets[handle].state != 1) return -1;
  const long sent = (long)send(sockets[handle].socket, (const char *)bytes, (int)size, 0);
  if (sent >= 0) return sent;
  if (would_block()) return 0;
  sockets[handle].state = -1;
  return -1;
}

long porth_tcp_recv(int handle, uint8_t *buffer, size_t capacity) {
  if (!valid(handle) || sockets[handle].state != 1) return -1;
  const long got = (long)recv(sockets[handle].socket, (char *)buffer, (int)capacity, 0);
  if (got > 0) return got;
  if (got < 0 && would_block()) return 0;
  sockets[handle].state = -1;
  return -1;
}

void porth_tcp_close(int handle) {
  if (!valid(handle)) return;
  close_socket(sockets[handle].socket);
  sockets[handle].used = 0;
  sockets[handle].state = -1;
}
