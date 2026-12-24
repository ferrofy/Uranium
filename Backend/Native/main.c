#include "native.h"
#include <shellapi.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

static int dispatch_json(const char *json) {
    if (!json || !json[0]) {
        out_write_str("{\"ok\":false,\"error\":\"empty json input\"}\n");
        return 1;
    }
    char *cmd = NULL;
    if (!json_get_string(json, "cmd", &cmd) || !cmd[0]) {
        free(cmd);
        out_write_str("{\"ok\":false,\"error\":\"missing cmd\"}\n");
        return 1;
    }
    int rc = 1;
    if (strcmp(cmd, "timer") == 0) {
        rc = cmd_timer();
    } else if (strcmp(cmd, "probe") == 0) {
        rc = cmd_probe_json(json);
    } else if (strcmp(cmd, "protect") == 0) {
        rc = cmd_protect_json(json);
    } else if (strcmp(cmd, "exec") == 0) {
        rc = cmd_exec_json(json);
    } else {
        out_write_str("{\"ok\":false,\"error\":\"unknown cmd\"}\n");
    }
    free(cmd);
    return rc;
}

static int run_main(void) {
    int argc = 0;
    wchar_t **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (!argv) {
        out_write_str("{\"ok\":false,\"error\":\"argv parse failed\"}\n");
        return 1;
    }
    int rc = 1;
    if (argc < 2 || wcscmp(argv[1], L"--stdin") == 0 || wcscmp(argv[1], L"json") == 0) {
        size_t len = 0;
        char *body = read_all_stdin(&len);
        rc = dispatch_json(body);
        free(body);
    } else if (wcscmp(argv[1], L"timer") == 0) {
        rc = cmd_timer();
    } else if (wcscmp(argv[1], L"probe") == 0) {
        rc = cmd_probe_args(argc - 2, argv + 2);
    } else if (wcscmp(argv[1], L"protect") == 0) {
        rc = cmd_protect_args(argc - 2, argv + 2);
    } else if (wcscmp(argv[1], L"exec") == 0) {
        rc = cmd_exec_args(argc - 2, argv + 2);
    } else {
        out_write_str("{\"ok\":false,\"error\":\"unknown subcommand\"}\n");
    }
    LocalFree(argv);
    return rc;
}

int WINAPI WinMain(HINSTANCE hInstance, HINSTANCE hPrevInstance, LPSTR lpCmdLine, int nShowCmd) {
    (void)hInstance;
    (void)hPrevInstance;
    (void)lpCmdLine;
    (void)nShowCmd;
    return run_main();
}
