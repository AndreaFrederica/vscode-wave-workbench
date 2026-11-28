`timescale 1ns/1ns
module x_arithmetic_width_tb;
  logic signed [1:0] a = 2'sb01;
  logic [1:0] shift = 2;
  logic [2:0] divisor = 3'd1;
  logic [1:0] other = 2'b01;
  logic [31:0] data_i = 32'h5aa55996;
  wire signed [7:0] wide = (a << shift) * 8'sd3;
  wire signed [7:0] signed_right = (a >>> shift) * 8'sd3;
  wire [7:0] unsigned_right = (a >>> shift) * 8'd3;
  wire [7:0] nested_zero = (8'd8 / divisor) + other;
  wire [0:0] selected = data_i[(a << shift) * 5'd1];
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_arithmetic_width_tb, "+all");
    #1 a[1] = 1'bx;
    #1 shift[0] = 1'bx;
    #1 divisor = '0;
    #1 other[0] = 1'bx;
    #2 $finish;
  end
endmodule
