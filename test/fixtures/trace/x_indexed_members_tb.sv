// SPDX-License-Identifier: MPL-2.0
`timescale 1ps/1ps

module x_indexed_members_tb #(parameter N = 2);
  typedef enum logic [1:0] {DEFAULT, HEAD, TAIL} tag_t;
  typedef struct packed {
    logic [2:0] payload;
    logic valid;
  } lane_t;
  typedef struct packed {
    logic [3:0] a;
    lane_t single;
    lane_t [1:2] lanes;
    lane_t [N-1:0] indirect;
    lane_t [1:0][2:1] matrix;
    tag_t [0:1] tags;
    logic tail;
  } packet_t;
  packet_t packet;
  logic [$bits(packet)-1:0] data = '0;
  assign packet = data;
  wire ready = packet.lanes[2].valid && !packet.tail;

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_indexed_members_tb, "+all");
    #1 data = 45'h123456789abc;
    #1 data[35:34] = 2'bxz;
    #1 data = 45'h0eacd49b3473;
    #1 $finish;
  end
endmodule
