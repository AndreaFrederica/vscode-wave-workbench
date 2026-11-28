`timescale 1ns/1ns
module x_held_port_driver_leaf(input logic enabled, data, output logic drive);
  always_comb drive = enabled ? data : 1'bz;
endmodule

module x_held_port_driver_tb;
  logic first = 1'b1, second = 1'b0, opposing = 1'b0;
  tri q;
  x_held_port_driver_leaf first_driver(first, 1'b1, q);
  x_held_port_driver_leaf second_driver(second, 1'b1, q);
  assign q = opposing ? 1'b0 : 1'bz;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_held_port_driver_tb, "+all");
    #3 opposing = 1;
    #2 second = 1;
    #1 first = 0;
    #1 $display("q=%b", q);
    #2 opposing = 0;
    #2 $finish;
  end
endmodule
