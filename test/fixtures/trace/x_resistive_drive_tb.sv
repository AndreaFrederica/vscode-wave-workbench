`timescale 1ns/1ns
module x_resistive_drive_tb;
  logic bypass = 1'b0, enable_supply = 1'b0;
  tri q, middle, remote, q_supply, remote_supply;
  assign (pull0, pull1) q = 1'b1;
  assign remote = 1'b0;
  rtran first(q, middle);
  rtran second(middle, remote);
  rtranif1 shortcut(q, remote, bypass);
  assign q_supply = 1'b1;
  assign (supply0, supply1) remote_supply = 1'b0;
  tranif1 supply_path(q_supply, remote_supply, enable_supply);
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_resistive_drive_tb, "+all");
    #5 bypass = 1;
    #1 enable_supply = 1;
    #2 bypass = 0;
    #1 enable_supply = 0;
    #1 $finish;
  end
endmodule
