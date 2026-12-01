// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

module clock_slot_observation_tb;
  bit launch_clk, capture_clk;
  bit select_a, select_b, enable = 1;
  logic a_q, b_q;
  bit launch_data;
  tri bridge, guarded_bridge;
  logic result, guarded_result;
  assign #(0, 0, 3) bridge = (select_a || select_b) ? b_q : 1'bz;
  assign #(0, 0, 3) guarded_bridge = enable ? a_q : 1'bz;
  always_ff @(posedge launch_clk) begin
    a_q <= launch_data;
    b_q <= 1;
  end
  always_ff @(posedge capture_clk) begin
    result <= bridge;
    guarded_result <= guarded_bridge;
  end

  task capture;
    capture_clk = 1;
    #1 capture_clk = 0;
  endtask

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_slot_observation_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_slot_observation_tb);
`endif
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #3 capture();
    #4 begin
      select_a = 1;
      select_b = 1;
      enable = 0;
      launch_data = 1;
      launch_clk = 1;
    end
    #1 capture();
    #2 capture();
    #1 begin
      select_a = 0;
      select_b = 0;
    end
    #1 capture();
    #6 $finish;
  end
endmodule
