`timescale 1ns/1ns
module x_held_primitive_driver_tb;
  logic first = 1'b1, gate_enable = 1'b0, opposing = 1'b0;
  tri q;
  assign q = first ? 1'b1 : 1'bz;
  bufif1 #(1, 1, 2) delayed_gate(q, 1'b1, gate_enable);
  assign q = opposing ? 1'b0 : 1'bz;

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_held_primitive_driver_tb, "+all");
    #3 opposing = 1;
    #2 gate_enable = 1;
    #2 first = 0;
    #1 first = 1;
    #1 gate_enable = 0;
    #3 opposing = 0;
    #2 $finish;
  end
endmodule
