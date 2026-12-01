// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_dynamic_zero_slot_tb;
  bit launch_clk, capture_clk, enable, low_enable;
  logic raw_q, low_q, sampled_q, sampled_low_q;
  int unsigned latency = 3;
  int unsigned low_latency = 4;
  tri bridge, low_bridge;

  always @(posedge launch_clk) begin
    raw_q <= 1'b1;
    low_q <= 1'b0;
  end
  always @(posedge capture_clk) begin
    sampled_q <= bridge;
    sampled_low_q <= low_bridge;
  end
  assign #(latency) bridge = enable ? raw_q : 1'bz;
  assign #(low_latency) low_bridge = low_enable ? low_q : 1'bz;

  task capture;
    capture_clk = 1;
    #1 capture_clk = 0;
  endtask

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_dynamic_zero_slot_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_dynamic_zero_slot_tb);
`endif
    #1 launch_clk = 1;
    #1 launch_clk = 0;
    #4 low_enable = 1;
    #4 enable = 1;    // 10 ns. The old 3 ns delay wins over the zero candidate.
    #0 latency = 0;
    #2 capture();    // 12 ns.
    #2 capture();    // 15 ns.
    #4 begin          // 20 ns. The zero delay wins over the 4 ns candidate.
      enable = 0;
      low_enable = 0;
    end
    #0 begin
      latency = 4;
      low_latency = 8;
    end
    #2 capture();    // 22 ns.
    #3 capture();    // 26 ns.
    #6 $finish;
  end
endmodule
