module x_held_switch_deadline_timebase;
  timeunit 1ps;
  timeprecision 1ps;
endmodule

module x_held_switch_deadline_tb;
  timeunit 1ns;
  timeprecision 100ps;
  x_held_switch_deadline_timebase fine();

  logic first_en = 1'b1, second_en = 1'b0, opposing = 1'b0;
  tri q, first, second;
  assign first = 1'b1;
  assign second = 1'b1;
  assign q = opposing ? 1'b0 : 1'bz;
  tranif1 #(2.15, 3.15) first_path(q, first, first_en);
  tranif1 #(2.25, 3.25) second_path(q, second, second_en);

  initial begin
    if ($test$plusargs("early_cancel")) #12.3 second_en = 0;
  end

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_held_switch_deadline_tb, "+all");
    #4 opposing = 1;
    #1 second_en = 1;
    #1 second_en = 0;
    if ($test$plusargs("reverse")) begin
      #2 second_en = 1;
      #2 first_en = 0;
      #3.2 first_en = 1;
      #4.8 opposing = 0;
    end else begin
      #4 second_en = 1;
      #2.3;
      if ($test$plusargs("nba")) second_en <= 0;
      else if (!$test$plusargs("early_cancel")) begin
        second_en = 0;
        if ($test$plusargs("repeat_closed") || $test$plusargs("repeat_open")) begin
          #0 second_en = 1;
          if ($test$plusargs("repeat_open")) #0 second_en = 0;
        end
      end
      #0.7 first_en = 0;
      #5 opposing = 0;
    end
    #2 $finish;
  end
endmodule
