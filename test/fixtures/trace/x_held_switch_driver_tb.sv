`timescale 1ns/1ns
module x_held_switch_driver_tb;
  logic first_en = 1'b1, second_en = 1'b0, opposing = 1'b0;
  logic remote_value = 1'b1;
  tri q, remote, alternate, middle;
  assign remote = remote_value;
  assign alternate = 1'b1;
  assign q = opposing ? 1'b0 : 1'bz;
  tranif1 first_path(q, remote, first_en);
  tranif1 second_path(q, middle, second_en);
  tran link_path(middle, alternate);

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_held_switch_driver_tb, "+all");
    #3 opposing = 1;
    #2 second_en = 1;
    #1 first_en = 0;
    #1 remote_value = 0;
    #1 remote_value = 1;
    #1 opposing = 0;
    #2 $finish;
  end
endmodule
