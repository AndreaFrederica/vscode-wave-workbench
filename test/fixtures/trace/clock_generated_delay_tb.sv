// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module clock_generated_delay_tb;
  bit launch_clk, capture_clk, edge_clk, enable;
  logic [1:0] data;
  for (genvar i = 0; i < 2; i++) begin : lane
    logic [1:0] raw_q;
    tri [1:0] bridge;
    logic [1:0] sampled_q, edge_q;
    always @(posedge launch_clk)
      raw_q <= i == 0 ? data : {data[0], data[1]};
    assign #(2, 5, 9) bridge = enable ? raw_q : 'z;
    always @(posedge capture_clk) sampled_q <= bridge;
    always @(posedge edge_clk) edge_q <= bridge;
  end

  task launch(input logic [1:0] value);
    data = value;
    launch_clk = 1;
    #1 launch_clk = 0;
  endtask
  task capture;
    capture_clk = 1;
    #1 capture_clk = 0;
  endtask

  initial begin
    #18;
    #0 edge_clk = 1;
    #1 edge_clk = 0;
    #26;
    #0 edge_clk = 1;
    #1 edge_clk = 0;
  end

  initial begin
`ifdef DUMP_FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, clock_generated_delay_tb);
`else
    $dumpfile("trace.vcd");
    $dumpvars(0, clock_generated_delay_tb);
`endif
    #1 launch(2'b11);
    #8 enable = 1;
    #3 capture();      // 13 ns.
    #2 launch(2'b10);  // 16 ns.
    #2 capture();      // 19 ns.
    #3 capture();      // 23 ns.
    #1 launch(2'b00);  // 25 ns.
    #3 capture();      // 29 ns.
    #2 capture();      // 32 ns.
    #1 launch(2'b11);  // 34 ns.
    #2 capture();      // 37 ns.
    #2 enable = 0;     // 40 ns.
    #3 capture();      // 43 ns.
    #3 capture();      // 47 ns.
    #2 capture();      // 50 ns.
    #3 $finish;
  end
endmodule
