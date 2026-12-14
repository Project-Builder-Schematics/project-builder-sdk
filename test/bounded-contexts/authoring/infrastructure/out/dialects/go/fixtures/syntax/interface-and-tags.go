package a

type I interface {
	M(int) error
}

type T struct {
	A int `json:"a"`
	I
}
