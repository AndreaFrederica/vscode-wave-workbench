// SPDX-License-Identifier: MPL-2.0
module packed_counters_tb;
  logic clk, rst_n;
  logic [3:0][3:0] count, increment, ring;
  for (genvar lane = 0; lane < 4; lane++) begin : counters
    assign increment[lane] = count[lane] + 1;
    always_ff @(posedge clk) begin
      if (!rst_n)
        count[lane] <= lane;
      else
        count[lane] <= increment[lane];
    end
  end
  always_ff @(posedge clk) begin
    if (!rst_n) begin
      ring <= 16'h8412;
    end else begin
      ring[3] <= ring[2];
      ring[2] <= ring[1];
      ring[1] <= ring[0];
      ring[0] <= ring[3];
    end
  end
  initial begin
`ifdef WITH_FSDB
    if ($test$plusargs("dumpFSDB")) begin
      $fsdbDumpfile("live.fsdb");
      $fsdbDumpvars(0, packed_counters_tb, "+all");
    end else
`endif
    begin
      $dumpfile("live.vcd");
      $dumpvars(0, packed_counters_tb);
    end
    clk = 0;
    rst_n = 0;
    #1 clk = 1;
    #1 clk = 0;
    rst_n = 1;
    repeat (3) begin
      #1 clk = 1;
      #1 clk = 0;
    end
    $finish;
  end
endmodule
