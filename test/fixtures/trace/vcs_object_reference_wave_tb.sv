// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module pointer_tb;
  typedef enum logic [6:3] {Idle = 4'h3, Busy = 4'hc} state_t;

  typedef struct packed {
    logic [4:7] flags;
    logic [2:0] count;
  } record_t;

  typedef union packed {
    logic [-3:3] raw;
    record_t fields;
  } record_union_t;

  class payload;
    logic [4:7] value;
    logic [-2:1] negative_index;
    bit [15:12] descending;
    logic [-1:0][4:7] matrix;
    state_t state;
    record_union_t packet;

    function new(int seed);
      value = seed;
      negative_index = 4'b1x0z;
      descending = 4'b1010;
      matrix = 8'b10xz_0110;
      state = Busy;
      packet.fields.flags = 4'b01xz;
      packet.fields.count = 3'b110;
    endfunction
  endclass

  class holder;
    payload child;
  endclass

  payload watched, saved, other;
  holder box;

  initial begin
    watched = new(3);
    saved = watched;
    other = new(3);
    box = new;
    box.child = watched;
    #2;
    watched = other;
    box.child = other;
    watched = null;
    box.child = null;
    watched = saved;
    box.child = saved;
    #2;
    watched = null;
    box.child = null;
    #2;
    watched = other;
    box.child = other;
    #3 $finish;
  end
endmodule
