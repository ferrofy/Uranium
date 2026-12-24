#include "native.h"
#include <tlhelp32.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

typedef struct {
    HANDLE pipe;
    char *data;
    size_t len;
    size_t cap;
    size_t limit;
} PipeReader;

static DWORD WINAPI pipe_reader_proc(LPVOID param) {
    PipeReader *r = (PipeReader *)param;
    char chunk[8192];
    DWORD read_n = 0;
    while (ReadFile(r->pipe, chunk, sizeof(chunk), &read_n, NULL) && read_n > 0) {
        if (r->len < r->limit) {
            size_t avail = r->limit - r->len;
            size_t copy = read_n < avail ? read_n : avail;
            if (r->len + copy + 1 > r->cap) {
                size_t ncap = r->cap ? r->cap * 2 : 4096;
                while (ncap < r->len + copy + 1) ncap *= 2;
                char *p = (char *)realloc(r->data, ncap);
                if (!p) break;
                r->data = p;
                r->cap = ncap;
            }
            memcpy(r->data + r->len, chunk, copy);
            r->len += copy;
            r->data[r->len] = '\0';
        }
    }
    return 0;
}

static void append_quoted_arg(wchar_t **buf, size_t *len, size_t *cap, const wchar_t *arg) {
    int need_quote = (!arg[0] || wcschr(arg, L' ') || wcschr(arg, L'\t') || wcschr(arg, L'"'));
    size_t alen = wcslen(arg);
    size_t worst = alen * 2 + 4;
    if (*len + worst + 2 > *cap) {
        size_t ncap = (*cap ? *cap * 2 : 512) + worst;
        wchar_t *np = (wchar_t *)realloc(*buf, ncap * sizeof(wchar_t));
        if (!np) return;
        *buf = np;
        *cap = ncap;
    }
    if (*len > 0) (*buf)[(*len)++] = L' ';
    if (!need_quote) {
        memcpy(*buf + *len, arg, alen * sizeof(wchar_t));
        *len += alen;
        (*buf)[*len] = L'\0';
        return;
    }
    (*buf)[(*len)++] = L'"';
    size_t bs = 0;
    for (size_t i = 0; i < alen; i++) {
        if (arg[i] == L'\\') {
            bs++;
        } else if (arg[i] == L'"') {
            for (size_t j = 0; j < bs * 2 + 1; j++) (*buf)[(*len)++] = L'\\';
            (*buf)[(*len)++] = L'"';
            bs = 0;
        } else {
            for (size_t j = 0; j < bs; j++) (*buf)[(*len)++] = L'\\';
            (*buf)[(*len)++] = arg[i];
            bs = 0;
        }
    }
    for (size_t j = 0; j < bs * 2; j++) (*buf)[(*len)++] = L'\\';
    (*buf)[(*len)++] = L'"';
    (*buf)[*len] = L'\0';
}

static int has_ext_ci(const wchar_t *path, const wchar_t *ext) {
    size_t plen = wcslen(path);
    size_t elen = wcslen(ext);
    if (plen < elen) return 0;
    return _wcsicmp(path + plen - elen, ext) == 0;
}

static void kill_process_tree(DWORD pid) {
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap != INVALID_HANDLE_VALUE) {
        PROCESSENTRY32W pe;
        pe.dwSize = sizeof(pe);
        if (Process32FirstW(snap, &pe)) {
            do {
                if (pe.th32ParentProcessID == pid && pe.th32ProcessID != pid) {
                    kill_process_tree(pe.th32ProcessID);
                }
            } while (Process32NextW(snap, &pe));
        }
        CloseHandle(snap);
    }
    HANDLE h = OpenProcess(PROCESS_TERMINATE, FALSE, pid);
    if (h) {
        TerminateProcess(h, 1);
        CloseHandle(h);
    }
}

static wchar_t *build_command_line(const wchar_t *file, const wchar_t **args, size_t arg_count) {
    wchar_t *cmd = NULL;
    size_t len = 0;
    size_t cap = 0;
    wchar_t resolved[4096];
    const wchar_t *exe = file;
    if (probe_executable(file, NULL, 0, NULL, 0, resolved, 4096)) exe = resolved;

    if (has_ext_ci(exe, L".cmd") || has_ext_ci(exe, L".bat")) {
        wchar_t comspec[MAX_PATH];
        if (!GetEnvironmentVariableW(L"ComSpec", comspec, MAX_PATH)) wcscpy(comspec, L"C:\\Windows\\System32\\cmd.exe");
        wchar_t *inner = NULL;
        size_t ilen = 0;
        size_t icap = 0;
        append_quoted_arg(&inner, &ilen, &icap, exe);
        for (size_t i = 0; i < arg_count; i++) append_quoted_arg(&inner, &ilen, &icap, args[i]);
        size_t total = wcslen(comspec) + (inner ? ilen : 0) + 32;
        cmd = (wchar_t *)malloc(total * sizeof(wchar_t));
        swprintf(cmd, total, L"\"%ls\" /d /s /c \"%ls\"", comspec, inner ? inner : L"");
        free(inner);
        return cmd;
    }

    if (has_ext_ci(exe, L".ps1")) {
        append_quoted_arg(&cmd, &len, &cap, L"powershell.exe");
        append_quoted_arg(&cmd, &len, &cap, L"-NoProfile");
        append_quoted_arg(&cmd, &len, &cap, L"-NonInteractive");
        append_quoted_arg(&cmd, &len, &cap, L"-WindowStyle");
        append_quoted_arg(&cmd, &len, &cap, L"Hidden");
        append_quoted_arg(&cmd, &len, &cap, L"-ExecutionPolicy");
        append_quoted_arg(&cmd, &len, &cap, L"Bypass");
        append_quoted_arg(&cmd, &len, &cap, L"-File");
        append_quoted_arg(&cmd, &len, &cap, exe);
        for (size_t i = 0; i < arg_count; i++) append_quoted_arg(&cmd, &len, &cap, args[i]);
        return cmd;
    }

    append_quoted_arg(&cmd, &len, &cap, exe);
    for (size_t i = 0; i < arg_count; i++) append_quoted_arg(&cmd, &len, &cap, args[i]);
    return cmd;
}

static int run_exec(const wchar_t *file, const wchar_t **args, size_t arg_count, const wchar_t *cwd, const char *stdin_data, int64_t timeout_ms) {
    double start = now_monotonic_ms();
    wchar_t *cmd = build_command_line(file, args, arg_count);
    if (!cmd) {
        out_write_str("{\"code\":-1,\"stdout\":\"\",\"stderr\":\"failed to build command line\",\"durationMs\":0,\"timedOut\":false}\n");
        return 0;
    }

    SECURITY_ATTRIBUTES sa;
    sa.nLength = sizeof(sa);
    sa.lpSecurityDescriptor = NULL;
    sa.bInheritHandle = TRUE;

    HANDLE out_r = NULL, out_w = NULL;
    HANDLE err_r = NULL, err_w = NULL;
    HANDLE in_r = NULL, in_w = NULL;

    CreatePipe(&out_r, &out_w, &sa, 0);
    CreatePipe(&err_r, &err_w, &sa, 0);
    CreatePipe(&in_r, &in_w, &sa, 0);

    SetHandleInformation(out_r, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(err_r, HANDLE_FLAG_INHERIT, 0);
    SetHandleInformation(in_w, HANDLE_FLAG_INHERIT, 0);

    STARTUPINFOW si;
    ZeroMemory(&si, sizeof(si));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    si.hStdOutput = out_w;
    si.hStdError = err_w;
    si.hStdInput = in_r;

    PROCESS_INFORMATION pi;
    ZeroMemory(&pi, sizeof(pi));

    DWORD flags = CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT;
    BOOL ok = CreateProcessW(NULL, cmd, NULL, NULL, TRUE, flags, NULL, cwd && cwd[0] ? cwd : NULL, &si, &pi);

    CloseHandle(out_w);
    CloseHandle(err_w);
    CloseHandle(in_r);
    free(cmd);

    if (!ok) {
        DWORD err = GetLastError();
        CloseHandle(out_r);
        CloseHandle(err_r);
        CloseHandle(in_w);
        double elapsed = now_monotonic_ms() - start;
        StrBuf sb;
        sb_init(&sb);
        sb_append_str(&sb, "{\"code\":-1,\"stdout\":\"\",\"stderr\":\"CreateProcessW failed\",\"winError\":");
        sb_append_u64(&sb, (uint64_t)err);
        sb_append_str(&sb, ",\"durationMs\":");
        sb_append_u64(&sb, (uint64_t)(elapsed < 0 ? 0 : elapsed));
        sb_append_str(&sb, ",\"timedOut\":false}\n");
        out_write_sb(&sb);
        sb_free(&sb);
        return 0;
    }

    PipeReader pr_out = { out_r, NULL, 0, 0, 4 * 1024 * 1024 };
    PipeReader pr_err = { err_r, NULL, 0, 0, 1 * 1024 * 1024 };
    HANDLE t_out = CreateThread(NULL, 0, pipe_reader_proc, &pr_out, 0, NULL);
    HANDLE t_err = CreateThread(NULL, 0, pipe_reader_proc, &pr_err, 0, NULL);

    if (stdin_data && stdin_data[0]) {
        size_t slen = strlen(stdin_data);
        size_t sent = 0;
        while (sent < slen) {
            DWORD chunk = (DWORD)((slen - sent) > 65536 ? 65536 : (slen - sent));
            DWORD written = 0;
            if (!WriteFile(in_w, stdin_data + sent, chunk, &written, NULL) || written == 0) break;
            sent += written;
        }
    }
    CloseHandle(in_w);

    DWORD wait_ms = (timeout_ms > 0) ? (DWORD)timeout_ms : INFINITE;
    DWORD wr = WaitForSingleObject(pi.hProcess, wait_ms);
    int timed_out = 0;
    int64_t exit_code = -1;

    if (wr == WAIT_TIMEOUT) {
        timed_out = 1;
        kill_process_tree(pi.dwProcessId);
        WaitForSingleObject(pi.hProcess, 3000);
    } else {
        DWORD ec = 0;
        if (GetExitCodeProcess(pi.hProcess, &ec)) exit_code = (int64_t)ec;
    }

    if (t_out) {
        WaitForSingleObject(t_out, 3000);
        CloseHandle(t_out);
    }
    if (t_err) {
        WaitForSingleObject(t_err, 3000);
        CloseHandle(t_err);
    }

    CloseHandle(out_r);
    CloseHandle(err_r);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);

    double elapsed = now_monotonic_ms() - start;
    StrBuf sb;
    sb_init(&sb);
    sb_append_str(&sb, "{\"code\":");
    sb_append_i64(&sb, exit_code);
    sb_append_str(&sb, ",\"stdout\":");
    sb_append_json_str(&sb, pr_out.data ? pr_out.data : "", pr_out.len);
    sb_append_str(&sb, ",\"stderr\":");
    sb_append_json_str(&sb, pr_err.data ? pr_err.data : "", pr_err.len);
    sb_append_str(&sb, ",\"durationMs\":");
    sb_append_u64(&sb, (uint64_t)(elapsed < 0 ? 0 : elapsed));
    sb_append_str(&sb, timed_out ? ",\"timedOut\":true}\n" : ",\"timedOut\":false}\n");
    out_write_sb(&sb);
    sb_free(&sb);
    free(pr_out.data);
    free(pr_err.data);
    return 0;
}

int cmd_exec_args(int argc, wchar_t **argv) {
    int64_t timeout_ms = 30000;
    const wchar_t *cwd = NULL;
    char *stdin_data = NULL;
    int i = 0;
    while (i < argc) {
        if (wcscmp(argv[i], L"--timeout") == 0 && i + 1 < argc) {
            timeout_ms = _wcstoi64(argv[++i], NULL, 10);
            i++;
        } else if (wcscmp(argv[i], L"--cwd") == 0 && i + 1 < argc) {
            cwd = argv[++i];
            i++;
        } else if (wcscmp(argv[i], L"--stdin") == 0 && i + 1 < argc) {
            free(stdin_data);
            stdin_data = wide_to_utf8(argv[++i]);
            i++;
        } else if (wcscmp(argv[i], L"--") == 0) {
            i++;
            break;
        } else {
            break;
        }
    }
    if (i >= argc) {
        free(stdin_data);
        out_write_str("{\"code\":-1,\"stdout\":\"\",\"stderr\":\"missing command\",\"durationMs\":0,\"timedOut\":false}\n");
        return 1;
    }
    int rc = run_exec(argv[i], (const wchar_t **)(argv + i + 1), (size_t)(argc - i - 1), cwd, stdin_data, timeout_ms);
    free(stdin_data);
    return rc;
}

int cmd_exec_json(const char *json) {
    char *file_u = NULL;
    if (!json_get_string(json, "file", &file_u) || !file_u[0]) {
        free(file_u);
        out_write_str("{\"code\":-1,\"stdout\":\"\",\"stderr\":\"missing file\",\"durationMs\":0,\"timedOut\":false}\n");
        return 1;
    }
    wchar_t *file = utf8_to_wide(file_u);
    free(file_u);

    char **args_u = NULL;
    size_t arg_count = 0;
    json_get_string_array(json, "args", &args_u, &arg_count);
    wchar_t **args = arg_count ? (wchar_t **)calloc(arg_count, sizeof(wchar_t *)) : NULL;
    for (size_t i = 0; i < arg_count; i++) args[i] = utf8_to_wide(args_u[i]);
    free_string_array(args_u, arg_count);

    char *cwd_u = NULL;
    wchar_t *cwd = NULL;
    if (json_get_string(json, "cwd", &cwd_u) && cwd_u[0]) cwd = utf8_to_wide(cwd_u);
    free(cwd_u);

    char *stdin_data = NULL;
    json_get_string(json, "stdin", &stdin_data);

    int64_t timeout_ms = 30000;
    json_get_int(json, "timeoutMs", &timeout_ms);

    int rc = run_exec(file, (const wchar_t **)args, arg_count, cwd, stdin_data, timeout_ms);

    free(file);
    for (size_t i = 0; i < arg_count; i++) free(args[i]);
    free(args);
    free(cwd);
    free(stdin_data);
    return rc;
}
