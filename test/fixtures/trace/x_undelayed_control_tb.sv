`timescale 1ns/100ps
module x_undelayed_control_tb;
  logic near_en = 0, far_en = 1, drive = 0;
  wire high_net, low_net, zero = 1'b0;
  wire low_source = 1'b1, masked_source = 1'b0;
  wire held, maybe_one = 1'b1;
  assign (pull0, pull1) high_net = 1'b1;
  assign (pull0, pull1) low_net = 1'b0;
  tranif1 high_path(high_net, zero, near_en);
  rtranif0 low_path(low_net, low_source, far_en);
  tranif1 masked_path(low_net, masked_source, 1'b0);

  assign (pull0, pull1) held = 1'b0;
  assign (pull0, pull1) held = drive ? 1'b1 : 1'bz;
  tranif1 held_path(held, maybe_one, near_en);

  always @(high_net or low_net or held)
    $display("probe %0t high=%v low=%v held=%v", $time, high_net, low_net, held);

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_undelayed_control_tb, "+all");
    #5 drive = 1;
    #5 near_en = 1'bx;
    far_en = 1'bz;
    #5 near_en = 0;
    far_en = 1;
    #5 $finish;
  end
endmodule
