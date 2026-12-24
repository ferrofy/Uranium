#include "native.h"
#include <ctype.h>
#include <stdlib.h>
#include <string.h>

static const char *skip_ws(const char *p) {
    while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
    return p;
}

static int hex_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static int append_utf8_cp(StrBuf *sb, unsigned int cp) {
    char tmp[4];
    if (cp <= 0x7F) {
        tmp[0] = (char)cp;
        return sb_append(sb, tmp, 1);
    }
    if (cp <= 0x7FF) {
        tmp[0] = (char)(0xC0 | (cp >> 6));
        tmp[1] = (char)(0x80 | (cp & 0x3F));
        return sb_append(sb, tmp, 2);
    }
    if (cp <= 0xFFFF) {
        tmp[0] = (char)(0xE0 | (cp >> 12));
        tmp[1] = (char)(0x80 | ((cp >> 6) & 0x3F));
        tmp[2] = (char)(0x80 | (cp & 0x3F));
        return sb_append(sb, tmp, 3);
    }
    tmp[0] = (char)(0xF0 | (cp >> 18));
    tmp[1] = (char)(0x80 | ((cp >> 12) & 0x3F));
    tmp[2] = (char)(0x80 | ((cp >> 6) & 0x3F));
    tmp[3] = (char)(0x80 | (cp & 0x3F));
    return sb_append(sb, tmp, 4);
}

static const char *parse_json_string(const char *p, char **out) {
    if (*p != '"') return NULL;
    p++;
    StrBuf sb;
    sb_init(&sb);
    while (*p && *p != '"') {
        if (*p == '\\') {
            p++;
            switch (*p) {
                case '"': sb_append_char(&sb, '"'); break;
                case '\\': sb_append_char(&sb, '\\'); break;
                case '/': sb_append_char(&sb, '/'); break;
                case 'b': sb_append_char(&sb, '\b'); break;
                case 'f': sb_append_char(&sb, '\f'); break;
                case 'n': sb_append_char(&sb, '\n'); break;
                case 'r': sb_append_char(&sb, '\r'); break;
                case 't': sb_append_char(&sb, '\t'); break;
                case 'u': {
                    unsigned int cp = 0;
                    for (int i = 0; i < 4; i++) {
                        int hv = hex_val(p[1 + i]);
                        if (hv < 0) {
                            sb_free(&sb);
                            return NULL;
                        }
                        cp = (cp << 4) | (unsigned int)hv;
                    }
                    p += 4;
                    if (cp >= 0xD800 && cp <= 0xDBFF && p[1] == '\\' && p[2] == 'u') {
                        unsigned int low = 0;
                        int ok = 1;
                        for (int i = 0; i < 4; i++) {
                            int hv = hex_val(p[3 + i]);
                            if (hv < 0) {
                                ok = 0;
                                break;
                            }
                            low = (low << 4) | (unsigned int)hv;
                        }
                        if (ok && low >= 0xDC00 && low <= 0xDFFF) {
                            cp = 0x10000 + (((cp - 0xD800) << 10) | (low - 0xDC00));
                            p += 6;
                        }
                    }
                    append_utf8_cp(&sb, cp);
                    break;
                }
                default:
                    sb_free(&sb);
                    return NULL;
            }
            p++;
        } else {
            sb_append_char(&sb, *p++);
        }
    }
    if (*p != '"') {
        sb_free(&sb);
        return NULL;
    }
    if (!sb.data) {
        sb.data = (char *)malloc(1);
        if (sb.data) sb.data[0] = '\0';
    }
    *out = sb.data;
    return p + 1;
}

static const char *skip_json_value(const char *p) {
    p = skip_ws(p);
    if (*p == '"') {
        char *tmp = NULL;
        const char *end = parse_json_string(p, &tmp);
        free(tmp);
        return end;
    }
    if (*p == '{') {
        p++;
        p = skip_ws(p);
        if (*p == '}') return p + 1;
        while (*p) {
            char *k = NULL;
            p = parse_json_string(skip_ws(p), &k);
            free(k);
            if (!p) return NULL;
            p = skip_ws(p);
            if (*p != ':') return NULL;
            p = skip_json_value(p + 1);
            if (!p) return NULL;
            p = skip_ws(p);
            if (*p == ',') {
                p++;
                continue;
            }
            if (*p == '}') return p + 1;
            return NULL;
        }
        return NULL;
    }
    if (*p == '[') {
        p++;
        p = skip_ws(p);
        if (*p == ']') return p + 1;
        while (*p) {
            p = skip_json_value(p);
            if (!p) return NULL;
            p = skip_ws(p);
            if (*p == ',') {
                p++;
                continue;
            }
            if (*p == ']') return p + 1;
            return NULL;
        }
        return NULL;
    }
    while (*p && *p != ',' && *p != '}' && *p != ']' && !isspace((unsigned char)*p)) p++;
    return p;
}

static const char *find_key_value(const char *json, const char *key) {
    const char *p = skip_ws(json);
    if (*p != '{') return NULL;
    p++;
    p = skip_ws(p);
    if (*p == '}') return NULL;
    while (*p) {
        char *k = NULL;
        p = parse_json_string(skip_ws(p), &k);
        if (!p) return NULL;
        p = skip_ws(p);
        if (*p != ':') {
            free(k);
            return NULL;
        }
        p = skip_ws(p + 1);
        if (strcmp(k, key) == 0) {
            free(k);
            return p;
        }
        free(k);
        p = skip_json_value(p);
        if (!p) return NULL;
        p = skip_ws(p);
        if (*p == ',') {
            p++;
            continue;
        }
        break;
    }
    return NULL;
}

int json_get_string(const char *json, const char *key, char **out_val) {
    *out_val = NULL;
    const char *v = find_key_value(json, key);
    if (!v || *v != '"') return 0;
    return parse_json_string(v, out_val) != NULL;
}

int json_get_int(const char *json, const char *key, int64_t *out_val) {
    const char *v = find_key_value(json, key);
    if (!v) return 0;
    char *end = NULL;
    long long parsed = strtoll(v, &end, 10);
    if (end == v) return 0;
    *out_val = (int64_t)parsed;
    return 1;
}

int json_get_string_array(const char *json, const char *key, char ***out_arr, size_t *out_count) {
    *out_arr = NULL;
    *out_count = 0;
    const char *p = find_key_value(json, key);
    if (!p || *p != '[') return 0;
    p = skip_ws(p + 1);
    if (*p == ']') return 1;
    char **items = NULL;
    size_t count = 0;
    size_t cap = 0;
    while (*p) {
        char *s = NULL;
        p = parse_json_string(skip_ws(p), &s);
        if (!p) {
            free_string_array(items, count);
            return 0;
        }
        if (count == cap) {
            size_t ncap = cap ? cap * 2 : 8;
            char **np = (char **)realloc(items, ncap * sizeof(char *));
            if (!np) {
                free(s);
                free_string_array(items, count);
                return 0;
            }
            items = np;
            cap = ncap;
        }
        items[count++] = s;
        p = skip_ws(p);
        if (*p == ',') {
            p++;
            continue;
        }
        if (*p == ']') {
            *out_arr = items;
            *out_count = count;
            return 1;
        }
        break;
    }
    free_string_array(items, count);
    return 0;
}

void free_string_array(char **arr, size_t count) {
    if (!arr) return;
    for (size_t i = 0; i < count; i++) free(arr[i]);
    free(arr);
}
