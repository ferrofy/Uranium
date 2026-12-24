#include "native.h"

double now_monotonic_ms(void) {
    static LARGE_INTEGER freq;
    static int ready = 0;
    if (!ready) {
        QueryPerformanceFrequency(&freq);
        ready = 1;
    }
    LARGE_INTEGER counter;
    QueryPerformanceCounter(&counter);
    if (freq.QuadPart == 0) return 0.0;
    return ((double)counter.QuadPart * 1000.0) / (double)freq.QuadPart;
}

uint64_t now_epoch_ms(void) {
    FILETIME ft;
    GetSystemTimeAsFileTime(&ft);
    ULARGE_INTEGER uli;
    uli.LowPart = ft.dwLowDateTime;
    uli.HighPart = ft.dwHighDateTime;
    const uint64_t epoch_diff = 116444736000000000ULL;
    if (uli.QuadPart < epoch_diff) return 0;
    return (uli.QuadPart - epoch_diff) / 10000ULL;
}

int cmd_timer(void) {
    double mono = now_monotonic_ms();
    uint64_t epoch = now_epoch_ms();
    StrBuf sb;
    sb_init(&sb);
    sb_append_str(&sb, "{\"ok\":true,\"monotonicMs\":");
    sb_append_double(&sb, mono, 3);
    sb_append_str(&sb, ",\"epochMs\":");
    sb_append_u64(&sb, epoch);
    sb_append_str(&sb, "}\n");
    out_write_sb(&sb);
    sb_free(&sb);
    return 0;
}
