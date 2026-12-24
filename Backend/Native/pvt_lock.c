#include "native.h"
#include <stdlib.h>
#include <wchar.h>

static int apply_protect_one(const wchar_t *action, const wchar_t *path, StrBuf *sb) {
    DWORD attrs = GetFileAttributesW(path);
    int exists = (attrs != INVALID_FILE_ATTRIBUTES);
    int ok = 0;
    int read_only = 0;
    DWORD err = 0;
    if (!exists) {
        err = GetLastError();
    } else if (_wcsicmp(action, L"status") == 0) {
        ok = 1;
        read_only = (attrs & FILE_ATTRIBUTE_READONLY) != 0;
    } else if (_wcsicmp(action, L"lock") == 0) {
        DWORD next = attrs | FILE_ATTRIBUTE_READONLY;
        ok = SetFileAttributesW(path, next) ? 1 : 0;
        if (ok) read_only = 1;
        else err = GetLastError();
    } else if (_wcsicmp(action, L"unlock") == 0) {
        DWORD next = attrs & ~(DWORD)FILE_ATTRIBUTE_READONLY;
        ok = SetFileAttributesW(path, next) ? 1 : 0;
        if (ok) read_only = 0;
        else err = GetLastError();
    } else {
        sb_append_str(sb, "{\"ok\":false,\"error\":\"invalid action\"}");
        return 0;
    }
    sb_append_str(sb, ok ? "{\"ok\":true,\"path\":" : "{\"ok\":false,\"path\":");
    sb_append_json_wstr(sb, path);
    sb_append_str(sb, ",\"action\":");
    sb_append_json_wstr(sb, action);
    sb_append_str(sb, exists ? ",\"exists\":true" : ",\"exists\":false");
    sb_append_str(sb, read_only ? ",\"readOnly\":true" : ",\"readOnly\":false");
    if (!ok && err) {
        sb_append_str(sb, ",\"winError\":");
        sb_append_u64(sb, (uint64_t)err);
    }
    sb_append_char(sb, '}');
    return ok;
}

static int run_protect_list(const wchar_t *action, const wchar_t **paths, size_t count) {
    StrBuf sb;
    sb_init(&sb);
    int all_ok = 1;
    if (count == 1) {
        all_ok = apply_protect_one(action, paths[0], &sb);
        sb_append_char(&sb, '\n');
    } else {
        sb_append_str(&sb, "{\"ok\":");
        StrBuf arr;
        sb_init(&arr);
        sb_append_char(&arr, '[');
        for (size_t i = 0; i < count; i++) {
            if (i > 0) sb_append_char(&arr, ',');
            if (!apply_protect_one(action, paths[i], &arr)) all_ok = 0;
        }
        sb_append_char(&arr, ']');
        sb_append_str(&sb, all_ok ? "true" : "false");
        sb_append_str(&sb, ",\"action\":");
        sb_append_json_wstr(&sb, action);
        sb_append_str(&sb, ",\"results\":");
        sb_append(&sb, arr.data, arr.len);
        sb_append_str(&sb, "}\n");
        sb_free(&arr);
    }
    out_write_sb(&sb);
    sb_free(&sb);
    return all_ok ? 0 : 1;
}

int cmd_protect_args(int argc, wchar_t **argv) {
    if (argc < 2) {
        out_write_str("{\"ok\":false,\"error\":\"usage: protect lock|unlock|status <path>...\"}\n");
        return 1;
    }
    const wchar_t *action = argv[0];
    if (_wcsicmp(action, L"lock") != 0 && _wcsicmp(action, L"unlock") != 0 && _wcsicmp(action, L"status") != 0) {
        out_write_str("{\"ok\":false,\"error\":\"invalid action\"}\n");
        return 1;
    }
    return run_protect_list(action, (const wchar_t **)(argv + 1), (size_t)(argc - 1));
}

int cmd_protect_json(const char *json) {
    char *action_u = NULL;
    if (!json_get_string(json, "action", &action_u) || !action_u[0]) {
        free(action_u);
        out_write_str("{\"ok\":false,\"error\":\"missing action\"}\n");
        return 1;
    }
    wchar_t *action = utf8_to_wide(action_u);
    free(action_u);
    char *single_u = NULL;
    char **multi_u = NULL;
    size_t multi_count = 0;
    int rc = 1;
    if (json_get_string_array(json, "paths", &multi_u, &multi_count) && multi_count > 0) {
        wchar_t **paths = (wchar_t **)calloc(multi_count, sizeof(wchar_t *));
        for (size_t i = 0; i < multi_count; i++) paths[i] = utf8_to_wide(multi_u[i]);
        rc = run_protect_list(action, (const wchar_t **)paths, multi_count);
        for (size_t i = 0; i < multi_count; i++) free(paths[i]);
        free(paths);
        free_string_array(multi_u, multi_count);
    } else if (json_get_string(json, "path", &single_u) && single_u[0]) {
        wchar_t *p = utf8_to_wide(single_u);
        const wchar_t *arr[1] = { p };
        rc = run_protect_list(action, arr, 1);
        free(p);
    } else {
        out_write_str("{\"ok\":false,\"error\":\"missing path\"}\n");
    }
    free(single_u);
    free(action);
    return rc;
}
