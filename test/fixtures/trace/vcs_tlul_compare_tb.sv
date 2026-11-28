// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module vcs_tlul_compare_tb;
  bit clk, rst_n;
  logic [108:0] h2d = '0;
  logic [65:0] d2h = '0;
  bit error_run;
  always #1 clk = !clk;

  task automatic request(input byte unsigned source, input int unsigned address);
    @(negedge clk);
    h2d = {1'b1, 3'd4, 3'b000, 2'd2, source, address, 4'hf, 32'h0, 23'h0, 1'b1};
    @(negedge clk);
    h2d[108] = 0;
  endtask

  task automatic response(input byte unsigned source, input bit denied);
    @(negedge clk);
    d2h = {1'b1, 3'd1, 3'b000, 2'd2, source, 1'b0, 32'h12345678, 14'h0, denied, 1'b1};
    @(negedge clk);
    d2h[65] = 0;
  endtask

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, vcs_tlul_compare_tb);
    error_run = $test$plusargs("error_run");
    #2 rst_n = 1;
    d2h[0] = 1;
    h2d[0] = 1;
    request(3, 'h40002000);
    request(7, 'h40002004);
    response(7, error_run);
    response(3, 0);
    if (error_run) begin
      request(7, 'h40002004);
      response(7, 0);
    end
    #4 $finish;
  end
endmodule
