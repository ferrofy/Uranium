CC = gcc
CFLAGS = -O2 -Wall -Wextra -mwindows
SRC = main.c json_out.c json_in.c timer.c probe.c pvt_lock.c runner.c
OUT = silent_runner.exe

all: $(OUT)

$(OUT): $(SRC) native.h
	$(CC) $(CFLAGS) -static -o $(OUT) $(SRC) || $(CC) $(CFLAGS) -o $(OUT) $(SRC)

clean:
	del /Q $(OUT) 2>nul
