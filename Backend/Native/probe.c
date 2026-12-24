#include "native.h"
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

static int file_exists_non_dir(const wchar_t *path) {
    DWORD attrs = GetFileAttributesW(path);
    if (attrs == INVALID_FILE_ATTRIBUTES) return 0;
    return (attrs & FILE_ATTRIBUTE_DIRECTORY) == 0;
}

static int has_skip_match(const wchar_t *path, const wchar_t **skips, size_t skip_count) {
    if (!skips || skip_count == 0) return 0;
    size_t len = wcslen(path);
    wchar_t *lower = (wchar_t *)malloc((len + 1) * sizeof(wchar_t));
    if (!lower) return 0;
    for (size_t i = 0; i <= len; i++) lower[i] = towlower(path[i]);
    int matched = 0;
    for (size_t s = 0; s < skip_count; s++) {
        size_t slen = wcslen(skips[s]);
        wchar_t *slow = (wchar_t *)malloc((slen + 1) * sizeof(wchar_t));
        if (!slow) continue;
        for (size_t i = 0; i <= slen; i++) slow[i] = towlower(skips[s][i]);
        if (slen > 0 && wcsstr(lower, slow) != NULL) matched = 1;
        free(slow);
        if (matched) break;
    }
    free(lower);
    return matched;
}

static int try_dir_with_exts(const wchar_t *dir, const wchar_t *name, const wchar_t **skips, size_t skip_count, wchar_t *out_path, size_t out_cap) {
    static const wchar_t *exts[] = { L"", L".exe", L".cmd", L".bat", L".com" };
    size_t dlen = wcslen(dir);
    if (dlen == 0) return 0;
    int need_sep = (dir[dlen - 1] != L'\\' && dir[dlen - 1] != L'/');
    for (size_t i = 0; i < sizeof(exts) / sizeof(exts[0]); i++) {
        wchar_t cand[4096];
        int n = swprintf(cand, sizeof(cand) / sizeof(cand[0]), L"%ls%ls%ls%ls", dir, need_sep ? L"\\" : L"", name, exts[i]);
        if (n <= 0 || (size_t)n >= out_cap) continue;
        if (!has_skip_match(cand, skips, skip_count) && file_exists_non_dir(cand)) {
            wcscpy(out_path, cand);
            return 1;
        }
    }
    return 0;
}

int probe_executable(const wchar_t *target, const wchar_t **extra_dirs, size_t dir_count, const wchar_t **skips, size_t skip_count, wchar_t *out_path, size_t out_cap) {
    if (!target || !target[0]) return 0;
    if (wcschr(target, L'\\') || wcschr(target, L'/')) {
        if (!has_skip_match(target, skips, skip_count) && file_exists_non_dir(target)) {
            if (wcslen(target) < out_cap) {
                wcscpy(out_path, target);
                return 1;
            }
        }
        return 0;
    }
    for (size_t i = 0; i < dir_count; i++) {
        if (try_dir_with_exts(extra_dirs[i], target, skips, skip_count, out_path, out_cap)) return 1;
    }
    DWORD plen = GetEnvironmentVariableW(L"PATH", NULL, 0);
    if (plen == 0) return 0;
    wchar_t *path_env = (wchar_t *)malloc((plen + 2) * sizeof(wchar_t));
    if (!path_env) return 0;
    GetEnvironmentVariableW(L"PATH", path_env, plen + 1);
    wchar_t *ctx = NULL;
    wchar_t *tok = wcstok_s(path_env, L";", &ctx);
    int found = 0;
    while (tok) {
        while (*tok == L' ' || *tok == L'"') tok++;
        size_t tlen = wcslen(tok);
        while (tlen > 0 && (tok[tlen - 1] == L' ' || tok[tlen - 1] == L'"')) tok[--tlen] = L'\0';
        if (tlen > 0 && try_dir_with_exts(tok, target, skips, skip_count, out_path, out_cap)) {
            found = 1;
            break;
        }
        tok = wcstok_s(NULL, L";", &ctx);
    }
    free(path_env);
    return found;
}

static void emit_probe_result(int found, const wchar_t *path) {
    StrBuf sb;
    sb_init(&sb);
    sb_append_str(&sb, found ? "{\"found\":true,\"path\":" : "{\"found\":false,\"path\":null");
    if (found) sb_append_json_wstr(&sb, path);
    sb_append_str(&sb, "}\n");
    out_write_sb(&sb);
    sb_free(&sb);
}

int cmd_probe_args(int argc, wchar_t **argv) {
    const wchar_t *target = NULL;
    const wchar_t *dirs[64];
    const wchar_t *skips[32];
    size_t dir_count = 0;
    size_t skip_count = 0;
    for (int i = 0; i < argc; i++) {
        if (wcscmp(argv[i], L"--dir") == 0 && i + 1 < argc) {
            if (dir_count < 64) dirs[dir_count++] = argv[++i];
            else i++;
        } else if (wcscmp(argv[i], L"--skip") == 0 && i + 1 < argc) {
            if (skip_count < 32) skips[skip_count++] = argv[++i];
            else i++;
        } else if (!target) {
            target = argv[i];
        }
    }
    if (!target) {
        out_write_str("{\"found\":false,\"path\":null,\"error\":\"missing target\"}\n");
        return 1;
    }
    wchar_t found_path[4096];
    found_path[0] = L'\0';
    int found = probe_executable(target, dirs, dir_count, skips, skip_count, found_path, 4096);
    emit_probe_result(found, found_path);
    return 0;
}

int cmd_probe_json(const char *json) {
    char *target_u = NULL;
    if (!json_get_string(json, "target", &target_u) || !target_u[0]) {
        free(target_u);
        out_write_str("{\"found\":false,\"path\":null,\"error\":\"missing target\"}\n");
        return 1;
    }
    wchar_t *target = utf8_to_wide(target_u);
    free(target_u);
    char **dirs_u = NULL;
    size_t dir_count = 0;
    json_get_string_array(json, "dirs", &dirs_u, &dir_count);
    wchar_t **dirs = dir_count ? (wchar_t **)calloc(dir_count, sizeof(wchar_t *)) : NULL;
    for (size_t i = 0; i < dir_count; i++) dirs[i] = utf8_to_wide(dirs_u[i]);
    free_string_array(dirs_u, dir_count);

    char **skips_u = NULL;
    size_t skip_count = 0;
    json_get_string_array(json, "skip", &skips_u, &skip_count);
    wchar_t **skips = skip_count ? (wchar_t **)calloc(skip_count, sizeof(wchar_t *)) : NULL;
    for (size_t i = 0; i < skip_count; i++) skips[i] = utf8_to_wide(skips_u[i]);
    free_string_array(skips_u, skip_count);

    wchar_t found_path[4096];
    found_path[0] = L'\0';
    int found = probe_executable(target, (const wchar_t **)dirs, dir_count, (const wchar_t **)skips, skip_count, found_path, 4096);
    emit_probe_result(found, found_path);

    free(target);
    for (size_t i = 0; i < dir_count; i++) free(dirs[i]);
    free(dirs);
    for (size_t i = 0; i < skip_count; i++) free(skips[i]);
    free(skips);
    return 0;
}
