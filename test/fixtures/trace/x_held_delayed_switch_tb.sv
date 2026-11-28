`timescale 1ns/1ns
module x_held_delayed_switch_tb;
  logic first_en = 1'b1, second_en = 1'b0, opposing = 1'b0;
  tri q, first, second;
  assign first = 1'b1;
  assign second = 1'b1;
  assign q = opposing ? 1'b0 : 1'bz;
  tranif1 #(2, 3) first_path(q, first, first_en);
  tranif1 #(2, 3) second_path(q, second, second_en);

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_held_delayed_switch_tb, "+all");
    #4 opposing = 1;
    #1 second_en = 1;
    #1 second_en = 0;
    #4 second_en = 1;
    #3 first_en = 0;
    #5 opposing = 0;
    #2 $finish;
  end
endmodule
