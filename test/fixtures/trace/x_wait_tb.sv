// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_wait_tb;
  logic a = 0, ready = 0, select = 0;
  logic clk = 0, direct = 0, delayed = 0, x_only = 0;

  always @(posedge clk) begin
    wait (ready || (select & ~select)) direct <= a ^ a;
  end

  always @(posedge clk) begin
    wait (ready);
    #2;
    delayed <= a | ~a;
  end

  always @(posedge clk) begin
    wait (ready && (select === 1'bx)) x_only <= a ^ a;
  end

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, x_wait_tb);
    #1 clk = 1;
    #1 clk = 0;
    #1 begin
      if ($test$plusargs("ONE")) begin a = 1; select = 1; end
      else if (!$test$plusargs("ZERO")) begin a = 1'bx; select = 1'bx; end
    end
    #1 ready = 1;
    #3 ready = 0;
    #1 $finish;
  end
endmodule
