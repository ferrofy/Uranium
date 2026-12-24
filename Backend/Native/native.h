#ifndef URANIUM_NATIVE_H
#define URANIUM_NATIVE_H

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <stddef.h>

typedef struct {
    char *data;
    size_t len;
    size_t cap;
} StrBuf;

void sb_init(StrBuf *sb);
void sb_free(StrBuf *sb);
int sb_reserve(StrBuf *sb, size_t extra);
int sb_append(StrBuf *sb, const char *s, size_t n);
int sb_append_str(StrBuf *sb, const char *s);
int sb_append_char(StrBuf *sb, char c);
int sb_append_json_str(StrBuf *sb, const char *s, size_t n);
int sb_append_json_wstr(StrBuf *sb, const wchar_t *ws);
int sb_append_u64(StrBuf *sb, uint64_t v);
int sb_append_i64(StrBuf *sb, int64_t v);
int sb_append_double(StrBuf *sb, double v, int precision);

char *wide_to_utf8(const wchar_t *ws);
wchar_t *utf8_to_wide(const char *s);

int out_write(const char *data, size_t len);
int out_write_str(const char *s);
int out_write_sb(const StrBuf *sb);
char *read_all_stdin(size_t *out_len);

int json_get_string(const char *json, const char *key, char **out_val);
int json_get_int(const char *json, const char *key, int64_t *out_val);
int json_get_string_array(const char *json, const char *key, char ***out_arr, size_t *out_count);
void free_string_array(char **arr, size_t count);

double now_monotonic_ms(void);
uint64_t now_epoch_ms(void);
int cmd_timer(void);

int probe_executable(const wchar_t *target, const wchar_t **extra_dirs, size_t dir_count, const wchar_t **skips, size_t skip_count, wchar_t *out_path, size_t out_cap);
int cmd_probe_args(int argc, wchar_t **argv);
int cmd_probe_json(const char *json);

int cmd_protect_args(int argc, wchar_t **argv);
int cmd_protect_json(const char *json);

int cmd_exec_args(int argc, wchar_t **argv);
int cmd_exec_json(const char *json);

#endif
