#include "native.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

void sb_init(StrBuf *sb) {
    sb->data = NULL;
    sb->len = 0;
    sb->cap = 0;
}

void sb_free(StrBuf *sb) {
    free(sb->data);
    sb->data = NULL;
    sb->len = 0;
    sb->cap = 0;
}

int sb_reserve(StrBuf *sb, size_t extra) {
    if (sb->len + extra + 1 <= sb->cap) return 1;
    size_t ncap = sb->cap ? sb->cap * 2 : 256;
    while (ncap < sb->len + extra + 1) ncap *= 2;
    char *p = (char *)realloc(sb->data, ncap);
    if (!p) return 0;
    sb->data = p;
    sb->cap = ncap;
    return 1;
}

int sb_append(StrBuf *sb, const char *s, size_t n) {
    if (!sb_reserve(sb, n)) return 0;
    if (n > 0) memcpy(sb->data + sb->len, s, n);
    sb->len += n;
    sb->data[sb->len] = '\0';
    return 1;
}

int sb_append_str(StrBuf *sb, const char *s) {
    return sb_append(sb, s, strlen(s));
}

int sb_append_char(StrBuf *sb, char c) {
    return sb_append(sb, &c, 1);
}

int sb_append_json_str(StrBuf *sb, const char *s, size_t n) {
    if (!sb_append_char(sb, '"')) return 0;
    for (size_t i = 0; i < n; i++) {
        unsigned char c = (unsigned char)s[i];
        switch (c) {
            case '"': if (!sb_append(sb, "\\\"", 2)) return 0; break;
            case '\\': if (!sb_append(sb, "\\\\", 2)) return 0; break;
            case '\b': if (!sb_append(sb, "\\b", 2)) return 0; break;
            case '\f': if (!sb_append(sb, "\\f", 2)) return 0; break;
            case '\n': if (!sb_append(sb, "\\n", 2)) return 0; break;
            case '\r': if (!sb_append(sb, "\\r", 2)) return 0; break;
            case '\t': if (!sb_append(sb, "\\t", 2)) return 0; break;
            default:
                if (c < 0x20) {
                    char esc[8];
                    snprintf(esc, sizeof(esc), "\\u%04x", c);
                    if (!sb_append(sb, esc, 6)) return 0;
                } else {
                    if (!sb_append_char(sb, (char)c)) return 0;
                }
                break;
        }
    }
    return sb_append_char(sb, '"');
}

char *wide_to_utf8(const wchar_t *ws) {
    if (!ws) return NULL;
    int need = WideCharToMultiByte(CP_UTF8, 0, ws, -1, NULL, 0, NULL, NULL);
    if (need <= 0) return NULL;
    char *out = (char *)malloc((size_t)need);
    if (!out) return NULL;
    WideCharToMultiByte(CP_UTF8, 0, ws, -1, out, need, NULL, NULL);
    return out;
}

wchar_t *utf8_to_wide(const char *s) {
    if (!s) return NULL;
    int need = MultiByteToWideChar(CP_UTF8, 0, s, -1, NULL, 0);
    if (need <= 0) return NULL;
    wchar_t *out = (wchar_t *)malloc((size_t)need * sizeof(wchar_t));
    if (!out) return NULL;
    MultiByteToWideChar(CP_UTF8, 0, s, -1, out, need);
    return out;
}

int sb_append_json_wstr(StrBuf *sb, const wchar_t *ws) {
    char *u = wide_to_utf8(ws);
    if (!u) return sb_append_str(sb, "null");
    int ok = sb_append_json_str(sb, u, strlen(u));
    free(u);
    return ok;
}

int sb_append_u64(StrBuf *sb, uint64_t v) {
    char buf[32];
    int n = snprintf(buf, sizeof(buf), "%llu", (unsigned long long)v);
    return n > 0 && sb_append(sb, buf, (size_t)n);
}

int sb_append_i64(StrBuf *sb, int64_t v) {
    char buf[32];
    int n = snprintf(buf, sizeof(buf), "%lld", (long long)v);
    return n > 0 && sb_append(sb, buf, (size_t)n);
}

int sb_append_double(StrBuf *sb, double v, int precision) {
    char buf[64];
    int n = snprintf(buf, sizeof(buf), "%.*f", precision, v);
    return n > 0 && sb_append(sb, buf, (size_t)n);
}

int out_write(const char *data, size_t len) {
    HANDLE h = GetStdHandle(STD_OUTPUT_HANDLE);
    if (!h || h == INVALID_HANDLE_VALUE) return 0;
    size_t sent = 0;
    while (sent < len) {
        DWORD chunk = (DWORD)((len - sent) > 65536 ? 65536 : (len - sent));
        DWORD written = 0;
        if (!WriteFile(h, data + sent, chunk, &written, NULL)) return 0;
        if (written == 0) break;
        sent += written;
    }
    return 1;
}

int out_write_str(const char *s) {
    return out_write(s, strlen(s));
}

int out_write_sb(const StrBuf *sb) {
    return out_write(sb->data ? sb->data : "", sb->len);
}

char *read_all_stdin(size_t *out_len) {
    HANDLE h = GetStdHandle(STD_INPUT_HANDLE);
    if (!h || h == INVALID_HANDLE_VALUE) return NULL;
    size_t cap = 4096;
    size_t len = 0;
    char *buf = (char *)malloc(cap);
    if (!buf) return NULL;
    for (;;) {
        if (len + 4096 + 1 > cap) {
            if (cap >= 4 * 1024 * 1024) break;
            cap *= 2;
            char *p = (char *)realloc(buf, cap);
            if (!p) {
                free(buf);
                return NULL;
            }
            buf = p;
        }
        DWORD read_n = 0;
        if (!ReadFile(h, buf + len, 4096, &read_n, NULL) || read_n == 0) break;
        len += read_n;
    }
    buf[len] = '\0';
    if (out_len) *out_len = len;
    return buf;
}
