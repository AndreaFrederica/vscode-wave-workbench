module x_held_runtime_switch_timebase;
  timeunit 1ps;
  timeprecision 1ps;
endmodule

module x_held_runtime_switch_tb;
  timeunit 1ns;
  timeprecision 100ps;
  x_held_runtime_switch_timebase fine();

  logic first_en = 1'b1, second_en = 1'b0, opposing = 1'b0;
  realtime turn_off = 3.15;
  realtime on_extra = 0.25;
  tri q, first, second;
  assign first = 1'b1;
  assign second = 1'b1;
  assign q = opposing ? 1'b0 : 1'bz;
  tranif1 #(2.15, turn_off) first_path(q, first, first_en);
  tranif1 #(2.0 + on_extra, 3.25ns) second_path(q, second, second_en);

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_held_runtime_switch_tb, "+all");
    #4 opposing = 1;
    #1 second_en = 1;
    #1 second_en = 0;
    if ($test$plusargs("delay_before_edge")) begin
      #3 on_extra = 1.25;
      turn_off = 2.15;
      #1 second_en = 1;
      #3 first_en = 0;
    end else if ($test$plusargs("delay_same_tick_before")) begin
      #4 on_extra = 1.25;
      second_en = 1;
      #3 first_en = 0;
    end else if ($test$plusargs("delay_same_tick_after")) begin
      #4 second_en = 1;
      on_extra = 1.25;
      #3 first_en = 0;
    end else begin
      #4 second_en = 1;
      #1 on_extra = 1.25;
      #2 first_en = 0;
    end
    #1 turn_off = 4.15;
    #4 opposing = 0;
    #2 $finish;
  end
endmodule
