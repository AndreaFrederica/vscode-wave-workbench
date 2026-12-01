// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ps
module union_views_tb;
  typedef struct packed {bit [3:0] upper; logic [3:0] lower;} mixed_t;
  typedef enum bit [7:0] {E0=0,E1=1} flags_t;
  typedef union packed {bit[7:0] bits; flags_t flags; mixed_t view; logic[7:0] raw;} union_t;
  union_t value;
  initial begin
    value.raw = 8'b1xz001zx;
    #6 value.raw = 8'h99;
    #3 $finish;
  end
endmodule
