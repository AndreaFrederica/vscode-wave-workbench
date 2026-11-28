`timescale 1ns/1ns
module x_nested_force_tb;
  wire [2:3][7:4] q;
  reg [2:3][7:4] data = 8'b00110101;
  assign q = data;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_nested_force_tb, "+all");
    #3 force q[2][5] = 1'bx;
    #1 force q[3][5] = 1'bx;
    #1 force q[3][5] = 1'bx;
    #1 release q[2][5];
    #1 release q[3][5];
`ifdef WAVE_OVERLAPPING_FORCE
    #1 force q[3][5] = 1'bx;
    #1 force q[3][6] = 1'bx;
    #1 force q[3][6] = 1'bx;
    #1 release q[3][5];
    #1 release q[3][6];
`endif
    #1 $finish;
  end
endmodule
