module x_held_expression_switch_timebase;
  timeunit 1ps;
  timeprecision 1ps;
endmodule

module x_held_expression_switch_paths #(
  parameter realtime FIRST_ON = 5.0,
  parameter realtime FIRST_OFF = 6.0,
  parameter realtime SECOND_EXTRA = 0.25
) (
  input logic first_en, second_en, opposing,
  output tri q, first, second
);
  timeunit 1ns;
  timeprecision 100ps;
  assign first = 1'b1;
  assign second = 1'b1;
  assign q = opposing ? 1'b0 : 1'bz;
  tranif1 #(FIRST_ON, FIRST_OFF) first_path(q, first, first_en);
  tranif1 #(2.0 + SECOND_EXTRA, 3.0 + SECOND_EXTRA) second_path(q, second, second_en);
endmodule

module x_held_expression_switch_tb;
  timeunit 1ns;
  timeprecision 100ps;
  x_held_expression_switch_timebase fine();
  logic first_en = 1'b1, second_en = 1'b0, opposing = 1'b0;
  tri q, first, second;
  x_held_expression_switch_paths #(.FIRST_ON(2.15), .FIRST_OFF(3.15)) dut (
    .first_en, .second_en, .opposing, .q, .first, .second
  );

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_held_expression_switch_tb, "+all");
    #4 opposing = 1;
    #1 second_en = 1;
    #1 second_en = 0;
    #4 second_en = 1;
    #3 first_en = 0;
    #5 opposing = 0;
    #2 $finish;
  end
endmodule
