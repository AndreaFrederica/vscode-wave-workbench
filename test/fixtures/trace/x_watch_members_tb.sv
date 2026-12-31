// SPDX-License-Identifier: MPL-2.0
`timescale 1ps/1ps

module x_watch_members_tb;
  typedef struct packed {
    logic [2:0] payload;
    logic valid;
  } lane_t;
  typedef struct packed {
    lane_t [1:0] lanes;
    logic failed;
  } packet_t;
  logic clk = 0;
  logic [7:0] data;
  logic fault = 0;
  packet_t packet;
  assign packet = {data, fault};
  wire ready = packet.lanes[1].valid && !packet.failed;
  wire unrelated = clk && ready;

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_watch_members_tb, "+all");
    // At startup the sampled word has a local order before a complete
    // cross-signal callback order is available.
    data[7] = 0;
    #0 data[6] = 0;
    #0 data[5] = 0;
    #0 data = 0;
    // FSDB stores the fields separately. The VPI watch sees all three
    // changes to the packed declaration before the end of this time slot.
    #1 data = 8'h20;
    #0 data = 8'h00;
    #0 data = 8'h10;
    #1 clk = 1;
    #1 data[2] = $test$plusargs("change_payload");
    #1 fault = 1;
    #1 $finish;
  end
endmodule
