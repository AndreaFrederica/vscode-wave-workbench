`timescale 1ns/100ps
module x_held_switch_xz_tb;
  logic first_en = 1, second_en = 0, opposing = 0;
  tri q, first, second, isolated, source;
  assign first = 1'b1;
  assign second = 1'b1;
  assign q = opposing ? 1'b0 : 1'bz;
  assign source = 1'b1;
  tranif1 #(2.15, 3.15) first_path(q, first, first_en);
  tranif1 #(2.25, 3.25) second_path(q, second, second_en);
  tranif1 #(2.25, 3.25) isolated_path(isolated, source, second_en);

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_held_switch_xz_tb, "+all");
    if ($test$plusargs("pending_unknown")) begin
      second_en = 1;
      #10 second_en = 1'bx;
      #1 opposing = 1;
      #3 second_en = 1;
    end else begin
      #4 opposing = 1;
      #6 second_en = $test$plusargs("use_z") ? 1'bz : 1'bx;
      #4 second_en = 1;
    end
    #1 first_en = 0;
    #6 opposing = 0;
    #2 $finish;
  end
endmodule
