module x_held_fractional_switch_timebase;
  timeunit 1ps;
  timeprecision 1ps;
endmodule

module x_held_fractional_switch_tb;
  timeunit 1ns;
  timeprecision 100ps;
  x_held_fractional_switch_timebase fine();

  logic first_en = 1'b1, second_en = 1'b0, opposing = 1'b0;
  tri q, first, second;
  assign first = 1'b1;
  assign second = 1'b1;
  assign q = opposing ? 1'b0 : 1'bz;
  tranif1 #(2.15, 3.15) first_path(q, first, first_en);
  tranif1 #(2.25ns, 3.25ns) second_path(q, second, second_en);

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_held_fractional_switch_tb, "+all");
    #4 opposing = 1;
    #1 second_en = 1;
    #1 second_en = 0;
    #4 second_en = 1;
    #3 first_en = 0;
    #5 opposing = 0;
    #2 $finish;
  end
endmodule
