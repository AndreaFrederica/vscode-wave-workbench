// SPDX-License-Identifier: MPL-2.0

`timescale 1ns/1ps
module packed_array_tb;
  typedef struct packed {logic [1:0] data; logic valid;} lane_t;
  typedef struct packed {
    logic pre;
    logic [1:0][0:2] matrix;
    lane_t [-1:0][1:0] lanes;
    logic tail;
  } packet_t;
  typedef union packed {packet_t packet; logic [19:0] raw;} payload_t;
  payload_t payload;
  initial begin
    payload.raw = 20'b1_10x0z1_011101100010_0;
    #4 payload.raw = 20'h8fdef;
    #4 $finish;
  end
endmodule
