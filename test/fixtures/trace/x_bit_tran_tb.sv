`timescale 1ns/1ns
module x_bit_tran_tb;
  logic enable = 1'b0;
  wire [7:4] q;
  tri [2:5] remote;
  wire link;
  assign q = 4'b1010;
  assign remote = 4'b0101;
  tranif1 lane(q[7], remote[2], enable);
  tranif1 local_lane(q[5], link, enable);
  tran remote_lane(link, remote[4]);
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_bit_tran_tb, "+all");
    #5 enable = 1;
    #4 enable = 0;
    #3 $finish;
  end
endmodule
