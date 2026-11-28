// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module verification_timeline_tb;
  bit clk, response, trigger;
  int cycle;
  int records;
  always #1 clk = !clk;
  always @(negedge clk) cycle++;

  task automatic record_attempt(
    string assertion_name, string attempt, time start_tick, string outcome, int line
  );
    $fdisplay(records,
      {"{\"kind\":\"assertion\",\"path\":\"verification_timeline_tb.%s\",",
       "\"attempt\":\"%s\",\"tick\":\"%0d\",\"endTick\":\"%0d\",\"result\":\"%s\",",
       "\"source\":{\"file\":\"%s\",\"line\":%0d},",
       "\"signals\":[\"verification_timeline_tb.response\"]}"},
      assertion_name, attempt, start_tick, $time, outcome, `__FILE__, line);
  endtask

  localparam int LongLine = `__LINE__ + 1;
  long_check: assert property (@(posedge clk) cycle == 0 |-> ##2 response)
    else record_attempt("long_check", "long-1", $time - 4, "fail", LongLine);

  localparam int ShortLine = `__LINE__ + 1;
  short_check: assert property (@(posedge clk) cycle == 1 |-> ##1 response)
    else record_attempt("short_check", "short-1", $time - 2, "fail", ShortLine);

  localparam int VacuousLine = `__LINE__ + 1;
  vacuous_check: assert property (@(posedge clk) trigger |-> response);
  cover property (@(posedge clk) cycle == 0 && !trigger)
    record_attempt("vacuous_check", "vacuous-1", $time, "vacuous", VacuousLine);

  initial begin
    records = $fopen("timeline.log", "w");
    $fdisplay(records, "WARNING startup message without a timestamp");
    $dumpfile("timeline.vcd");
    $dumpvars(0, verification_timeline_tb);
    #7;
    $fclose(records);
    $finish;
  end
endmodule
