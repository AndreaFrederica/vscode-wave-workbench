`timescale 1ns/1ns
module x_port_drive_leaf(input logic data, output logic drive);
  always_comb drive = data;
endmodule
module x_port_drive_tb;
  logic a = 1'b1, b = 1'b1;
  tri q;
  x_port_drive_leaf a_driver(a, q);
  x_port_drive_leaf b_driver(b, q);
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_port_drive_tb, "+all");
    #5 b = 0;
    #3 b = 1;
    #2 $finish;
  end
endmodule
