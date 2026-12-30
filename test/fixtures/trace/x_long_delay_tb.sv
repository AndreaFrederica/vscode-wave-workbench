// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_long_delay_tb;
  logic data = 0, enable = 1;
  logic busy = 0, permit = 0;
  wire q, secondary, through, forwarded, masked;
  and #(120) slow(q, data, enable);
  buf #(75) follower(secondary, q);
  delay_port dut(.d(q), .q(through), .delayed(forwarded));
  and #(175) dense(masked, busy, permit);

  initial begin
`ifdef VERILATOR
    $dumpfile("trace.vcd");
    $dumpvars(0, x_long_delay_tb);
`else
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_long_delay_tb, "+all");
`endif
    #5 data = 1;
    #1 data = 0;
    #149 data = 1;
    #198 enable = 0;
    #2 data = 0;
  end

  initial begin
    repeat (231) #1 busy = ~busy;
    #10 permit = 1;
    #251 permit = 0;
    repeat (152) #1 busy = ~busy;
    #40 $finish;
  end
endmodule

module delay_port(input wire d, output wire q, output wire delayed);
  assign q = d;
  assign #75 delayed = d;
endmodule
